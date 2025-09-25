// Content script to extract questions and options from web pages
(function() {
  // Hardcoded API key - user can change in settings
  const OPENROUTER_KEY = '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';
  
  let floatingBtn = null;
  let answersPanel = null;
  let opacity = 1;
  let isProcessing = false;
  
  // Create floating button on page load
  createFloatingUI();
  
  // Listen for messages from popup
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    try {
      if (request.action === 'extractQuestion') {
        const result = extractQuestionFromPage();
        sendResponse(result);
      } else if (request.action === 'extractAllQuestions') {
        const items = extractAllQuestionsFromPage();
        sendResponse({ items });
      } else if (request.action === 'applyAnswer') {
        const success = applyAnswerToPage(request.payload.question, request.payload.options, request.payload.letter);
        sendResponse({ success });
      } else if (request.action === 'setOpacity') {
        setUIOpacity(request.opacity);
        sendResponse({ success: true });
      } else if (request.action === 'toggleUI') {
        toggleUIVisibility(request.visible);
        sendResponse({ success: true });
      }
    } catch (error) {
      sendResponse({ error: error.message, items: [] });
    }
    return true;
  });

  function isQuestionText(text) {
    if (!text) return false;
    const t = text.trim();
    if (t.length < 8 || t.length > 500) return false;
    const lower = t.toLowerCase();
    // Filter out page titles and headers that are too generic
    if (lower.includes('test page') || lower.includes('extractor') || lower.includes('designed to test')) return false;
    return /\?$/.test(t) || (lower.startsWith('what ') && t.length > 15) || (lower.startsWith('which ') && t.length > 15) || (lower.includes('question') && /\?/.test(t));
  }

  function extractAllQuestionsFromPage() {
    const results = [];

    // Strategy A: Group by radio/checkbox name
    const inputs = Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
    const byName = new Map();
    inputs.forEach(inp => {
      if (!inp.name) return;
      if (inp.offsetParent === null) return; // hidden
      if (!byName.has(inp.name)) byName.set(inp.name, []);
      byName.get(inp.name).push(inp);
    });

    byName.forEach(group => {
      const options = Array.from(new Set(group.map(findLabelForInput).filter(Boolean).map(s => s.trim()).filter(s => s.length >= 1 && s.length <= 300)));
      if (options.length >= 2 && options.length <= 8) {
        const q = findQuestionForGroup(group) || '';
        if (q && isQuestionText(q)) results.push({ question: cleanQuestion(q), options, inputGroup: group });
      }
    });

    // Strategy B: Question node followed by list-like options
    const qNodes = document.querySelectorAll('h1, h2, h3, h4, p, .question-text, [class*="question"], [data-question]');
    qNodes.forEach(node => {
      const qText = (node.textContent || '').trim();
      if (!isQuestionText(qText)) return;
      const opts = collectOptionsNear(node);
      if (opts.length >= 2 && opts.length <= 8) {
        results.push({ question: cleanQuestion(qText), options: opts, sourceNode: node });
      }
    });

    // Deduplicate by question text similarity
    const seen = new Set();
    const unique = [];
    results.forEach(item => {
      const normalized = item.question.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
      const key = normalized.slice(0, 50); // Use first 50 chars for similarity
      if (!seen.has(key) && normalized.length > 10) { 
        seen.add(key); 
        unique.push(item); 
      }
    });

    return unique;
  }

  function collectOptionsNear(startNode) {
    const options = [];
    const optionSelectors = ['li', '[class*="option"]', '[class*="choice"]', '.answer-option', '.answer-choice', '[data-option]'];

    // Search next siblings first
    let sib = startNode.nextElementSibling;
    let hops = 0;
    while (sib && hops < 8 && options.length < 8) {
      optionSelectors.forEach(sel => {
        sib.querySelectorAll(sel).forEach(el => {
          const t = (el.textContent || '').trim();
          if (t.length > 1 && t.length < 300 && !t.toLowerCase().includes('test') && !t.toLowerCase().includes('extractor')) {
            options.push(t);
          }
        });
      });
      hops++; sib = sib.nextElementSibling;
    }

    // If still empty, search within the same container
    if (options.length < 2) {
      const container = startNode.closest('section, article, .question, .question-container, .quiz, .card, form') || startNode.parentElement;
      if (container) {
        optionSelectors.forEach(sel => {
          container.querySelectorAll(sel).forEach(el => {
            const t = (el.textContent || '').trim();
            if (t.length > 1 && t.length < 300 && !t.toLowerCase().includes('test') && !t.toLowerCase().includes('extractor')) {
              options.push(t);
            }
          });
        });
      }
    }

    // Normalize and limit - clean A), B), C) prefixes more aggressively
    const cleaned = Array.from(new Set(options.map(o => {
      let clean = o.replace(/^\s*[A-H][\)\.]\s*/, '').trim();
      // Remove duplicate option text that might be concatenated
      const words = clean.split(/\s+/);
      if (words.length > 10) clean = words.slice(0, 10).join(' '); // limit word count
      return clean;
    }).filter(o => o.length > 1 && o.length < 200)));
    return cleaned.slice(0, 6);
  }

  function findQuestionForGroup(group) {
    // Try within closest container scanning upwards for a question-like text
    const first = group[0];
    let el = first.closest('section, article, .question, .question-container, .quiz, .card, form, div') || first.parentElement;
    let rounds = 0;
    while (el && rounds < 5) {
      // scan previous siblings
      let prev = el.previousElementSibling;
      while (prev) {
        const t = (prev.textContent || '').trim();
        if (isQuestionText(t)) return t;
        prev = prev.previousElementSibling;
      }
      // try headings inside container but skip generic ones
      const heads = el.querySelectorAll('h1, h2, h3, h4, .question-text, [class*="question"], [data-question]');
      for (const h of heads) {
        const t = (h.textContent || '').trim();
        if (isQuestionText(t) && !t.toLowerCase().includes('extractor') && !t.toLowerCase().includes('test page')) {
          return t;
        }
      }
      el = el.parentElement;
      rounds++;
    }

    // Fallback: nearest heading above in DOM order by geometry
    const rect = first.getBoundingClientRect();
    let best = '';
    let bestDist = Infinity;
    document.querySelectorAll('h1, h2, h3, h4, p').forEach(h => {
      const t = (h.textContent || '').trim();
      if (!isQuestionText(t)) return;
      if (t.toLowerCase().includes('extractor') || t.toLowerCase().includes('test page')) return;
      const r = h.getBoundingClientRect();
      if (r.bottom <= rect.top) {
        const d = rect.top - r.bottom;
        if (d < bestDist) { bestDist = d; best = t; }
      }
    });
    return best;
  }

  function extractQuestionFromPage() {
    const all = extractAllQuestionsFromPage();
    return all[0] || { question: 'No question found', options: ['No options found'] };
  }

  function cleanQuestion(q) {
    return q.replace(/^\s*Question\s*[:#-]?\s*/i, '').trim();
  }

  function findLabelForInput(input) {
    // Strategy 1: Look for associated label element
    if (input.id) {
      const label = document.querySelector(`label[for="${input.id}"]`);
      if (label) return label.textContent;
    }

    // Strategy 2: Look for parent label
    const parentLabel = input.closest('label');
    if (parentLabel) {
      return parentLabel.textContent.replace(input.textContent || '', '').trim();
    }

    // Strategy 3: Look for sibling text
    const parent = input.parentElement;
    if (parent) {
      const text = parent.textContent.trim();
      return text;
    }

  return null;
  }

  function applyAnswerToPage(question, options, letter) {
    try {
      console.log('Applying answer:', { question, options, letter });
      
      // Strategy 1: Find radio/checkbox inputs by matching question and options
      const inputs = document.querySelectorAll('input[type="radio"], input[type="checkbox"]');
      
      for (const input of inputs) {
        const label = findLabelForInput(input);
        if (!label) continue;
        
        // Check if this label matches the expected option
        const optionIndex = letter.charCodeAt(0) - 65; // A=0, B=1, etc
        const expectedOption = options[optionIndex];
        if (!expectedOption) continue;
        
        // Normalize and compare
        const normalizedLabel = label.replace(/^\s*[A-H][\)\.]\s*/, '').trim().toLowerCase();
        const normalizedExpected = expectedOption.toLowerCase().trim();
        
        if (normalizedLabel.includes(normalizedExpected) || normalizedExpected.includes(normalizedLabel)) {
          if (!input.checked) {
            input.checked = true;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            input.dispatchEvent(new Event('click', { bubbles: true }));
            console.log('Selected option:', label);
            return true;
          }
        }
      }
      
      // Strategy 2: Look for clickable elements with option text
      const clickables = document.querySelectorAll('button, div[onclick], span[onclick], .option, .choice, [role="button"]');
      const optionIndex = letter.charCodeAt(0) - 65;
      const expectedOption = options[optionIndex];
      
      if (expectedOption) {
        for (const el of clickables) {
          const text = (el.textContent || '').trim();
          const normalizedText = text.replace(/^\s*[A-H][\)\.]\s*/, '').trim().toLowerCase();
          const normalizedExpected = expectedOption.toLowerCase().trim();
          
          if (normalizedText.includes(normalizedExpected) || normalizedExpected.includes(normalizedText)) {
            el.click();
            console.log('Clicked option:', text);
            return true;
          }
        }
      }
      
      return false;
    } catch (e) {
      console.error('Error applying answer:', e);
      return false;
    }
  }
  
  function createFloatingUI() {
    // Create floating button
    floatingBtn = document.createElement('button');
    floatingBtn.className = 'ai-floating-btn';
    floatingBtn.innerHTML = '🤖 AI Quiz';
    floatingBtn.style.opacity = opacity;
    floatingBtn.addEventListener('click', processQuestionsWithAI);
    document.body.appendChild(floatingBtn);
    
    // Load settings
    chrome.storage.local.get(['ui_opacity', 'ui_visible'], (res) => {
      if (res.ui_opacity !== undefined) {
        opacity = res.ui_opacity;
        if (floatingBtn) floatingBtn.style.opacity = opacity;
      }
      if (res.ui_visible === false) {
        toggleUIVisibility(false);
      }
    });
  }
  
  async function processQuestionsWithAI() {
    if (isProcessing) return;
    isProcessing = true;
    
    try {
      floatingBtn.innerHTML = '⏳ Processing...';
      
      // Extract all text content from page
      const pageContent = document.body.innerText;
      
      // Get API key from storage or use hardcoded
      const settings = await new Promise(resolve => {
        chrome.storage.local.get(['or_key', 'model_prefs'], (res) => {
          resolve({
            apiKey: res.or_key || OPENROUTER_KEY,
            modelPrefs: res.model_prefs || { grok: true, gemma: true, deepseek: true }
          });
        });
      });
      
      // Ask AI to extract and answer questions
      const prompt = `Please analyze this webpage content and:
1. Find all real multiple-choice questions
2. For each question, identify the correct answer options
3. Determine the correct answer

Webpage content:
${pageContent.slice(0, 8000)}

Respond in JSON format:
{
  "questions": [
    {
      "question": "What is the capital of France?",
      "options": ["London", "Berlin", "Paris", "Madrid"],
      "answer": "C",
      "reasoning": "Paris is the capital of France"
    }
  ]
}`;
      
      const response = await callOpenRouterAPI('x-ai/grok-4-fast:free', prompt, settings.apiKey);
      const aiResult = JSON.parse(response);
      
      showAnswersPanel(aiResult.questions);
      
    } catch (error) {
      console.error('AI processing error:', error);
      showErrorPanel(error.message);
    } finally {
      floatingBtn.innerHTML = '🤖 AI Quiz';
      isProcessing = false;
    }
  }
  
  async function callOpenRouterAPI(model, prompt, apiKey) {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': window.location.href,
        'X-Title': 'AI Quiz Extension'
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
        max_tokens: 2048
      })
    });
    
    if (!response.ok) {
      throw new Error(`API error: ${response.status}`);
    }
    
    const data = await response.json();
    return data.choices[0].message.content;
  }
  
  function showAnswersPanel(questions) {
    // Remove existing panel
    if (answersPanel) answersPanel.remove();
    
    // Create answers panel
    answersPanel = document.createElement('div');
    answersPanel.className = 'ai-answers-panel';
    answersPanel.style.opacity = opacity;
    
    let html = `
      <div class="hdr">
        <div class="title">🤖 AI Answers</div>
        <div class="controls">
          <button class="btn secondary" onclick="this.closest('.ai-answers-panel').remove()">✕</button>
        </div>
      </div>
    `;
    
    questions.forEach((q, idx) => {
      html += `
        <div class="q" data-idx="${idx}">
          <div class="qt">${q.question}</div>
          <div class="opt">${q.options.map((opt, i) => `${String.fromCharCode(65+i)}. ${opt}`).join(' • ')}</div>
          <div class="ans">Answer: ${q.answer} - ${q.options[q.answer.charCodeAt(0)-65] || 'N/A'}</div>
          <div class="row">
            <button class="btn" onclick="applyAnswerFromPanel('${q.question}', ${JSON.stringify(q.options)}, '${q.answer}')">✓ Apply Answer</button>
          </div>
        </div>
      `;
    });
    
    html += `
      <div class="row">
        <button class="btn" onclick="applyAllAnswersFromPanel()">✓ Apply All</button>
        <button class="btn secondary" onclick="this.closest('.ai-answers-panel').remove()">Close</button>
      </div>
    `;
    
    answersPanel.innerHTML = html;
    answersPanel.dataset.questions = JSON.stringify(questions);
    document.body.appendChild(answersPanel);
  }
  
  function showErrorPanel(error) {
    if (answersPanel) answersPanel.remove();
    
    answersPanel = document.createElement('div');
    answersPanel.className = 'ai-answers-panel';
    answersPanel.style.opacity = opacity;
    answersPanel.innerHTML = `
      <div class="hdr">
        <div class="title">❌ Error</div>
        <button class="btn warn" onclick="this.closest('.ai-answers-panel').remove()">✕</button>
      </div>
      <div style="color:#ef4444; margin:8px 0;">${error}</div>
      <div class="row">
        <button class="btn secondary" onclick="this.closest('.ai-answers-panel').remove()">Close</button>
      </div>
    `;
    document.body.appendChild(answersPanel);
  }
  
  function setUIOpacity(newOpacity) {
    opacity = newOpacity;
    if (floatingBtn) floatingBtn.style.opacity = opacity;
    if (answersPanel) answersPanel.style.opacity = opacity;
    chrome.storage.local.set({ ui_opacity: opacity });
  }
  
  function toggleUIVisibility(visible) {
    const display = visible ? 'flex' : 'none';
    if (floatingBtn) floatingBtn.style.display = display;
    if (answersPanel && !visible) answersPanel.remove();
    chrome.storage.local.set({ ui_visible: visible });
  }
  
  // Global functions for panel buttons
  window.applyAnswerFromPanel = function(question, options, letter) {
    applyAnswerToPage(question, options, letter);
  };
  
  window.applyAllAnswersFromPanel = function() {
    const panel = document.querySelector('.ai-answers-panel');
    if (!panel) return;
    
    try {
      const questions = JSON.parse(panel.dataset.questions);
      questions.forEach(q => {
        applyAnswerToPage(q.question, q.options, q.answer);
      });
    } catch (e) {
      console.error('Apply all error:', e);
    }
  };
})();
