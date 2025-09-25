document.addEventListener('DOMContentLoaded', function() {
  // Elements
  const findAllBtn = document.getElementById('findAllBtn');
  const analyzeBtn = document.getElementById('analyzeBtn');
  const status = document.getElementById('status');
  const questionsContainer = document.getElementById('questionsContainer');
  const questionPreview = document.getElementById('questionPreview');
  const questionText = document.getElementById('questionText');
  const optionsList = document.getElementById('optionsList');
  const aiResults = document.getElementById('aiResults');
  const finalAnswer = document.getElementById('finalAnswer');
  const finalAnswerText = document.getElementById('finalAnswerText');
  const confidence = document.getElementById('confidence');

  // Settings elements
  const orApiKeyInput = document.getElementById('orApiKey');
  const orSiteUrlInput = document.getElementById('orSiteUrl');
  const orSiteTitleInput = document.getElementById('orSiteTitle');
  const modelGrok = document.getElementById('model-grok');
  const modelGemma = document.getElementById('model-gemma');
  const modelDeepseek = document.getElementById('model-deepseek');
  const settingsSection = document.getElementById('settingsSection');
  const settingsShow = document.getElementById('settingsShow');
  const settingsHide = document.getElementById('settingsHide');
  const opacitySlider = document.getElementById('opacitySlider');
  const opacityValue = document.getElementById('opacityValue');
  const uiVisible = document.getElementById('uiVisible');

  const MODELS = [
    { key: 'grok', label: 'Grok-4-Fast', model: 'x-ai/grok-4-fast:free', css: 'grok' },
    { key: 'gemma', label: 'Gemma 3 12B-It', model: 'google/gemma-3-12b-it:free', css: 'gemma' },
    { key: 'deepseek', label: 'DeepSeek v3.1', model: 'deepseek/deepseek-chat-v3.1:free', css: 'deepseek' }
  ];

  let detected = [];
  let selectedIndex = -1;
  let selectedSet = new Set();

  // Load settings
  chrome.storage.local.get(['or_key','or_site','or_title','model_prefs','ui_opacity','ui_visible'], (res) => {
    if (res.or_key) orApiKeyInput.value = res.or_key;
    if (res.or_site) orSiteUrlInput.value = res.or_site;
    if (res.or_title) orSiteTitleInput.value = res.or_title;
    const prefs = res.model_prefs || { grok: true, gemma: true, deepseek: true };
    modelGrok.checked = prefs.grok !== false;
    modelGemma.checked = prefs.gemma !== false;
    modelDeepseek.checked = prefs.deepseek !== false;
    
    // UI controls
    const opacity = res.ui_opacity !== undefined ? res.ui_opacity : 1;
    opacitySlider.value = opacity;
    opacityValue.textContent = Math.round(opacity * 100) + '%';
    uiVisible.checked = res.ui_visible !== false;
    
    updateSettingsVisibility();
  });

  // Persist settings on change
  [orApiKeyInput, orSiteUrlInput, orSiteTitleInput].forEach(inp => {
    inp.addEventListener('change', () => {
      chrome.storage.local.set({ or_key: orApiKeyInput.value, or_site: orSiteUrlInput.value, or_title: orSiteTitleInput.value });
      updateSettingsVisibility();
    });
  });
  if (settingsHide) settingsHide.addEventListener('click', ()=>{ settingsSection.style.display='none'; settingsShow.style.display='block'; });
  if (settingsShow) settingsShow.addEventListener('click', ()=>{ settingsSection.style.display='block'; settingsShow.style.display='none'; });
  
  // UI controls
  opacitySlider.addEventListener('input', async () => {
    const opacity = parseFloat(opacitySlider.value);
    opacityValue.textContent = Math.round(opacity * 100) + '%';
    chrome.storage.local.set({ ui_opacity: opacity });
    
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    chrome.tabs.sendMessage(tab.id, { action: 'setOpacity', opacity });
  });
  
  uiVisible.addEventListener('change', async () => {
    const visible = uiVisible.checked;
    chrome.storage.local.set({ ui_visible: visible });
    
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    chrome.tabs.sendMessage(tab.id, { action: 'toggleUI', visible });
  });
  [modelGrok, modelGemma, modelDeepseek].forEach(cb => {
    cb.addEventListener('change', () => {
      chrome.storage.local.set({ model_prefs: { grok: modelGrok.checked, gemma: modelGemma.checked, deepseek: modelDeepseek.checked } });
    });
  });

  findAllBtn.addEventListener('click', async () => {
    resetUI();
    try {
      setLoading(findAllBtn, true);
      showStatus('Scanning page for questions...', 'loading');
      const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
      const results = await chrome.tabs.sendMessage(tab.id, { action: 'extractAllQuestions' });

      detected = (results && results.items) ? results.items : [];
      if (!detected.length) throw new Error('No questions detected on this page');

      renderDetectedList(detected);
      showStatus(`Found ${detected.length} question(s). Select one and click Analyze.`, 'success');
      analyzeBtn.disabled = false;
    } catch (e) {
      console.error(e);
      showStatus(`Error: ${e.message}`, 'error');
      analyzeBtn.disabled = true;
    } finally {
      setLoading(findAllBtn, false, '🔎 Find All Questions');
    }
  });

  analyzeBtn.addEventListener('click', async () => {
    try {
      const settings = await getSettings();
      if (!settings.apiKey) {
        showStatus('OpenRouter API key is missing. Add it in settings above.', 'error');
        return;
      }

      setLoading(analyzeBtn, true);
      showStatus('Getting answers from selected AI models...', 'loading');

      const selectedModels = MODELS.filter(m => (settings.modelPrefs[m.key] !== false));

      // Analyze each selected question sequentially to avoid rate limits
      for (const idx of Array.from(selectedSet)) {
        const { question, options } = detected[idx];
        selectItem(idx, false);
        showQuestionPreview({ question, options });
        const answers = await getOpenRouterAnswers(question, options, settings, selectedModels);
        const finalResult = calculateFinalAnswer(answers.map(a => a.answer), options);
        renderResultInline(idx, finalResult);
        // Auto-tick on the page
        await applyAnswerOnPage(question, options, finalResult.answer);
      }

      showStatus('Analysis complete!', 'success');
    } catch (e) {
      console.error(e);
      showStatus(`Error: ${e.message}`, 'error');
    } finally {
      setLoading(analyzeBtn, false, '📊 Analyze Selected');
    }
  });

  function setLoading(btn, isLoading, label) {
    if (!btn) return;
    btn.disabled = !!isLoading;
    btn.innerHTML = isLoading ? '<div class="spinner"></div>' : (label || btn.textContent);
  }

  function showStatus(message, type) {
    status.textContent = message;
    status.className = `status ${type}`;
    status.classList.remove('hidden');
  }

  function resetUI() {
    questionsContainer.innerHTML = '';
    questionPreview.classList.add('hidden');
    aiResults.classList.add('hidden');
    aiResults.innerHTML = '';
    finalAnswer.classList.add('hidden');
  }

  function renderDetectedList(items) {
    questionsContainer.innerHTML = '';
    selectedSet.clear();
    items.forEach((item, idx) => {
      const div = document.createElement('div');
      div.className = 'list-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = `qcb-${idx}`;
      cb.addEventListener('change', ()=>{
        if (cb.checked) selectedSet.add(idx); else selectedSet.delete(idx);
        analyzeBtn.disabled = selectedSet.size === 0;
        selectItem(idx, false);
      });
      const block = document.createElement('div');
      block.className = 'q-block';
      block.innerHTML = `<div class=\"q-line\">Q${idx+1}. ${escapeHtml(item.question).slice(0, 200)}</div>
                         <div class=\"q-opts\">${item.options.map((o,i)=>`${String.fromCharCode(65+i)}. ${escapeHtml(o)}`).join(' · ')}</div>`;
      block.addEventListener('click', ()=>{ cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); });
      div.appendChild(cb);
      div.appendChild(block);
      questionsContainer.appendChild(div);
    });
    analyzeBtn.disabled = selectedSet.size === 0;
  }

  function selectItem(idx, toggle=true) {
    selectedIndex = idx;
    Array.from(questionsContainer.children).forEach((c, i) => c.classList.toggle('selected', i === idx));
    const item = detected[idx];
    showQuestionPreview(item);
  }

  function showQuestionPreview(data) {
    questionText.textContent = data.question;
    optionsList.innerHTML = data.options.map((opt, i) => `<div class="option">${String.fromCharCode(65 + i)}. ${escapeHtml(opt)}</div>`).join('');
    questionPreview.classList.remove('hidden');
  }

  async function getSettings() {
    return new Promise(resolve => {
      chrome.storage.local.get(['or_key','or_site','or_title','model_prefs'], (res) => {
        const cfg = {
          apiKey: res.or_key || orApiKeyInput.value.trim(),
          siteUrl: res.or_site || orSiteUrlInput.value.trim(),
          siteTitle: res.or_title || orSiteTitleInput.value.trim(),
          modelPrefs: res.model_prefs || { grok: modelGrok.checked, gemma: modelGemma.checked, deepseek: modelDeepseek.checked }
        };
        resolve(cfg);
      });
    });
  }

  async function getOpenRouterAnswers(question, options, settings, modelList) {
    const prompt = `You are helping with a multiple-choice question.\n\nQuestion: ${question}\n\nOptions:\n${options.map((opt, i) => `${String.fromCharCode(65 + i)}. ${opt}`).join('\n')}\n\nAnswer ONLY with the single letter of the correct option (A, B, C, D, etc).`;

    const tasks = modelList.map(async (m) => {
      try {
        const content = await callOpenRouterAPI(m.model, prompt, settings);
        const letter = extractLetterFromResponse(content);
        return { modelKey: m.key, modelLabel: m.label, css: m.css, raw: content, answer: letter };
      } catch (err) {
        console.error(m.model, err);
        return { modelKey: m.key, modelLabel: m.label, css: m.css, raw: String(err), answer: 'Error' };
      }
    });

    return Promise.all(tasks);
  }

  async function callOpenRouterAPI(model, prompt, settings) {
    const headers = {
      'Authorization': `Bearer ${settings.apiKey}`,
      'Content-Type': 'application/json'
    };
    if (settings.siteUrl) headers['HTTP-Referer'] = settings.siteUrl;
    if (settings.siteTitle) headers['X-Title'] = settings.siteTitle;

    const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
        max_tokens: 64
      })
    });
    if (!resp.ok) throw new Error(`OpenRouter error: ${resp.status}`);
    const data = await resp.json();
    return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
  }

  function extractLetterFromResponse(response) {
    const match = String(response).match(/[A-H]/i);
    return match ? match[0].toUpperCase() : 'Unknown';
  }

  function showAIResultsDynamic(results) {
    aiResults.innerHTML = '';
    results.forEach(r => {
      if (r.answer === 'Error') return;
      const row = document.createElement('div');
      row.className = `ai-result ${r.css}`;
      row.innerHTML = `<span class="ai-name">${r.modelLabel}:</span><span class="ai-answer">${r.answer}</span>`;
      aiResults.appendChild(row);
    });
    aiResults.classList.remove('hidden');
  }

  function renderResultInline(idx, result) {
    const item = questionsContainer.children[idx];
    if (!item) return;
    let res = item.querySelector('.result-line');
    if (!res) { res = document.createElement('div'); res.className = 'result-line'; item.appendChild(res); }
    res.textContent = `Answer: ${result.answer} • ${result.fullText} • Confidence ${result.confidence}`;
  }

  async function applyAnswerOnPage(question, options, letter) {
    try {
      const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
      await chrome.tabs.sendMessage(tab.id, { action: 'applyAnswer', payload: { question, options, letter } });
    } catch (e) { console.warn('applyAnswer failed', e); }
  }

  function calculateFinalAnswer(answers, options) {
    const valid = answers.filter(a => a !== 'Error' && a !== 'Unknown');
    if (!valid.length) return { answer: 'No valid answers', confidence: '0%', fullText: 'Unable to determine' };

    const counts = {};
    valid.forEach(a => { counts[a] = (counts[a] || 0) + 1; });
    const mostCommon = Object.keys(counts).reduce((a,b) => counts[a]>counts[b]?a:b);
    const confidencePct = Math.round((counts[mostCommon] / valid.length) * 100);
    const idx = mostCommon.charCodeAt(0) - 65;
    const fullText = options[idx] || mostCommon;
    return { answer: mostCommon, confidence: `${confidencePct}%`, fullText };
  }

  function showFinalAnswer(result) {
    finalAnswerText.textContent = `${result.answer}. ${result.fullText}`;
    confidence.textContent = `Confidence: ${result.confidence}`;
    finalAnswer.classList.remove('hidden');
  }

  function updateSettingsVisibility() {
    const hasKey = (orApiKeyInput.value || '').trim().length > 0;
    if (hasKey) { settingsSection.style.display = 'none'; settingsShow.style.display = 'block'; }
    else { settingsSection.style.display = 'block'; settingsShow.style.display = 'none'; }
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  }
});
