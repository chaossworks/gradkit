(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = 'gradkit.workspace.v1';
  const THEME_KEY = 'gradkit.theme.v1';
  document.documentElement.dataset.theme = localStorage.getItem(THEME_KEY) || 'dark';
  const defaultWorkspace = { profile: null, document: { title: 'Untitled notes', content: '' }, snippets: [], recent: [], semesterGrades: [] };
  let workspace = loadWorkspace();
  let cloudClient = null;
  let cloudUser = null;
  let saveTimer = null;
  let toastTimer = null;
  let currentView = 'home';
  let pdfMode = 'merge';
  let pdfFiles = [];
  let imageOriginal = null;
  let imageObjectUrl = null;
  let semesterGrades = Array.isArray(workspace.semesterGrades) ? workspace.semesterGrades : [];
  let pyodideWorker = null;
  let pyodidePromise = null;
  let pyodideRunId = 0;
  const pyodidePending = new Map();

  const codeSamples = {
    javascript: `// Try changing the values and run again.\nconst student = { name: "A student", semester: 6 };\nconsole.log("Hello, GradKit!");\nconsole.log("Semester:", student.semester);\n\nconst marks = [82, 91, 76, 88];\nconst average = marks.reduce((a, b) => a + b, 0) / marks.length;\nconsole.log("Average marks:", average);`,
    html: `<!doctype html>\n<html>\n<head>\n  <style>\n    body { font-family: system-ui; padding: 28px; color: #20243a; }\n    .card { background: #f0eeff; padding: 22px; border-radius: 14px; }\n    button { border: 0; border-radius: 8px; padding: 9px 14px; background: #6657d9; color: white; }\n  </style>\n</head>\n<body>\n  <div class="card">\n    <h1>Hey, builder 👋</h1>\n    <p>Your HTML preview is live.</p>\n    <button onclick="this.textContent = 'It works!'">Try me</button>\n  </div>\n</body>\n</html>`,
    python: `# Python runs in your browser with Pyodide.\nname = "GradKit"\nmarks = [82, 91, 76, 88]\naverage = sum(marks) / len(marks)\n\nprint(f"Hello from {name}!")\nprint(f"Average marks: {average:.2f}")`,
    cpp: `#include <iostream>\nusing namespace std;\n\nint main() {\n    cout << "Hello, GradKit!" << endl;\n    int marks[] = {82, 91, 76, 88};\n    int total = 0;\n    for (int mark : marks) total += mark;\n    cout << "Average: " << total / 4.0 << endl;\n    return 0;\n}`,
    java: `public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello, GradKit!");\n        int[] marks = {82, 91, 76, 88};\n        int total = 0;\n        for (int mark : marks) total += mark;\n        System.out.println("Average: " + (total / 4.0));\n    }\n}`
  };

  function loadWorkspace() {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!stored || typeof stored !== 'object') return structuredClone(defaultWorkspace);
      const merged = { ...defaultWorkspace, ...stored };
      // Remove the old site-owner name that was mistakenly seeded as every visitor's profile.
      if (['chaosworks', 'chaossworks'].includes((merged.profile?.name || '').trim().toLowerCase())) merged.profile = null;
      return merged;
    } catch (_) { return structuredClone(defaultWorkspace); }
  }

  function storeWorkspace() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace)); }
    catch (error) { toast('Local storage is full. Export a copy of your work.'); }
  }

  function markSaving() {
    $('saveStatus').textContent = 'Saving…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveWorkspace, 450);
  }

  async function saveWorkspace() {
    storeWorkspace();
    if (cloudClient && cloudUser) {
      try {
        const { error } = await cloudClient.from('user_workspaces').upsert({
          user_id: cloudUser.id,
          display_name: workspace.profile?.name || cloudUser.email?.split('@')[0] || 'Student',
          workspace: workspace,
          updated_at: new Date().toISOString()
        });
        if (error) throw error;
        $('saveStatus').textContent = 'Synced to cloud';
      } catch (error) {
        $('saveStatus').textContent = 'Saved here · cloud sync issue';
        console.warn('GradKit cloud save:', error.message);
      }
    } else {
      $('saveStatus').textContent = 'Saved on this device';
    }
  }

  function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
  }

  function formatSize(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function safeFileName(name) {
    return (name || 'gradkit-file').replace(/[^a-z0-9._-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 90) || 'gradkit-file';
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }

  function downloadText(text, filename, mime = 'text/plain;charset=utf-8') {
    downloadBlob(new Blob([text], { type: mime }), filename);
  }

  function navigate(view) {
    const next = $(`view-${view}`);
    if (!next) return;
    currentView = view;
    document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el === next));
    document.querySelectorAll('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.view === view));
    const nav = document.querySelector(`.nav-item[data-view="${view}"]`);
    $('pageCrumb').textContent = nav ? nav.textContent.trim() : view === 'saved' ? 'Saved work' : 'Overview';
    $('sidebar').classList.remove('open');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (view === 'saved') renderSavedWork();
  }

  document.querySelectorAll('.nav-item').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.view)));
  document.querySelectorAll('[data-open]').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.open)));
  $('mobileMenu').addEventListener('click', () => $('sidebar').classList.toggle('open'));

  function addRecent(title, type) {
    const item = { title, type, at: new Date().toISOString() };
    workspace.recent = [item, ...(workspace.recent || []).filter((x) => !(x.title === title && x.type === type))].slice(0, 8);
    markSaving();
    renderRecent();
  }

  function renderRecent() {
    const list = $('recentList');
    const recent = workspace.recent || [];
    if (!recent.length) {
      list.innerHTML = '<div class="empty-state"><span class="empty-icon">⌁</span><strong>Your work will show up here.</strong><p>Open a tool and save something to get started.</p></div>';
      return;
    }
    list.innerHTML = recent.slice(0, 5).map((item) => `<div class="saved-item"><span class="saved-icon">${item.type === 'Code' ? '&lt;/&gt;' : item.type === 'PDF' ? '▤' : '▱'}</span><div class="saved-info"><strong>${escapeHTML(item.title)}</strong><small>${escapeHTML(item.type)} · ${new Date(item.at).toLocaleDateString()}</small></div></div>`).join('');
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  // Workspace identity and optional Supabase cloud sync.
  function initCloud() {
    const config = window.GRADKIT_CONFIG || {};
    const configured = config.supabaseUrl && config.supabaseAnonKey && window.supabase?.createClient;
    $('cloudStatus').innerHTML = configured ? '<span class="status-dot-mini"></span><span>Cloud sync is ready. Sign in to connect this workspace.</span>' : '<span class="status-dot-mini"></span><span>Cloud sync is not configured yet. Local mode works now.</span>';
    if (!configured) return;
    try {
      cloudClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
      cloudClient.auth.getSession().then(({ data }) => {
        if (data.session) onCloudSession(data.session);
      });
      cloudClient.auth.onAuthStateChange((_event, session) => onCloudSession(session));
    } catch (error) { console.warn('Supabase initialization failed:', error); }
  }

  async function onCloudSession(session) {
    cloudUser = session?.user || null;
    if (cloudUser) {
      try {
        const { data, error } = await cloudClient.from('user_workspaces').select('workspace').eq('user_id', cloudUser.id).maybeSingle();
        if (error) throw error;
        if (data?.workspace) {
          workspace = { ...defaultWorkspace, ...data.workspace, profile: { name: data.workspace.profile?.name || cloudUser.email?.split('@')[0] || 'Student', email: cloudUser.email, mode: 'cloud' } };
          semesterGrades = workspace.semesterGrades || [];
          storeWorkspace();
          hydrateDocument(); renderRecent(); renderAccount();
        } else {
          workspace.profile = { name: cloudUser.email?.split('@')[0] || 'Student', email: cloudUser.email, mode: 'cloud' };
          await saveWorkspace();
        }
        $('accountModal').classList.add('hidden');
        toast('Cloud workspace connected.');
      } catch (error) { $('authMessage').textContent = `Signed in, but workspace sync failed: ${error.message}`; }
    } else if (workspace.profile?.mode === 'cloud') {
      workspace.profile = null; markSaving(); renderAccount();
    }
  }

  function renderAccount() {
    const name = workspace.profile?.name || 'Guest workspace';
    const initial = (name[0] || 'G').toUpperCase();
    $('profileName').textContent = name;
    $('profileMode').textContent = workspace.profile?.mode === 'cloud' ? 'Cloud sync enabled' : 'Saved on this device';
    $('avatarInitial').textContent = initial;
    $('topAccount').textContent = initial;
  }

  function openAccountModal() {
    $('authMessage').textContent = '';
    $('localName').value = workspace.profile?.name || '';
    const configured = !!cloudClient;
    $('accountCloudForm').classList.toggle('hidden', !configured);
    $('accountLocalForm').classList.remove('hidden');
    $('cloudStatus').innerHTML = configured ? '<span class="status-dot-mini"></span><span>Cloud sync is ready.</span>' : '<span class="status-dot-mini"></span><span>Cloud sync is not configured yet. Local mode works now.</span>';
    $('accountModal').classList.remove('hidden');
  }

  $('profileButton').addEventListener('click', openAccountModal);
  function renderThemeToggle() {
    const dark = document.documentElement.dataset.theme === 'dark';
    $('themeIcon').textContent = dark ? '☼' : '◐';
    $('themeLabel').textContent = dark ? 'Light' : 'Dark';
    $('themeToggle').setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  }
  $('themeToggle').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem(THEME_KEY, next);
    renderThemeToggle();
  });
  renderThemeToggle();
  $('topAccount').addEventListener('click', openAccountModal);
  document.querySelectorAll('[data-close-modal]').forEach((button) => button.addEventListener('click', () => {
    if (!workspace.profile) { $('authMessage').textContent = 'Choose a name to start your local workspace.'; return; }
    $('accountModal').classList.add('hidden');
  }));
  $('accountModal').addEventListener('click', (event) => {
    if (event.target === $('accountModal') && workspace.profile) $('accountModal').classList.add('hidden');
  });
  $('continueLocal').addEventListener('click', () => {
    const name = $('localName').value.trim();
    if (!name) { $('authMessage').textContent = 'Add your name to continue.'; return; }
    workspace.profile = { name, mode: 'local' };
    storeWorkspace(); renderAccount(); $('accountModal').classList.add('hidden'); toast('Your local workspace is ready.');
  });
  $('useLocal').addEventListener('click', () => { $('accountCloudForm').classList.add('hidden'); $('accountLocalForm').classList.remove('hidden'); });
  $('signIn').addEventListener('click', async () => authWithSupabase('signin'));
  $('signUp').addEventListener('click', async () => authWithSupabase('signup'));
  async function authWithSupabase(mode) {
    if (!cloudClient) { $('authMessage').textContent = 'Add your Supabase URL and anon key in config.js first.'; return; }
    const email = $('authEmail').value.trim(); const password = $('authPassword').value;
    if (!email || password.length < 6) { $('authMessage').textContent = 'Enter a valid email and a password with at least 6 characters.'; return; }
    $('authMessage').textContent = 'Connecting…';
    const result = mode === 'signup' ? await cloudClient.auth.signUp({ email, password }) : await cloudClient.auth.signInWithPassword({ email, password });
    if (result.error) { $('authMessage').textContent = result.error.message; return; }
    $('authMessage').textContent = mode === 'signup' && !result.data.session ? 'Account created. Check your email to confirm it, then sign in.' : 'Connected.';
  }
  $('learnPrivacy').addEventListener('click', () => toast('Files are processed in your browser. Only workspace text and saved snippets sync when you connect Supabase.'));

  // Tool search.
  $('toolSearch').addEventListener('input', (event) => {
    const query = event.target.value.toLowerCase().trim();
    document.querySelectorAll('#toolGrid .tool-card').forEach((card) => { card.classList.toggle('hidden', query && !card.textContent.toLowerCase().includes(query)); });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) { event.preventDefault(); $('toolSearch').focus(); }
    if (event.key === 'Escape') $('accountModal').classList.add('hidden');
  });

  // Code playground.
  const codeLanguage = $('codeLanguage');
  $('codeInput').value = codeSamples.javascript;
  function updateCodeLanguage() {
    const language = codeLanguage.value;
    $('fileLabel').textContent = ({ javascript: 'main.js', html: 'index.html', python: 'main.py', cpp: 'main.cpp', java: 'Main.java' })[language];
    $('htmlPreviewWrap').classList.toggle('hidden', language !== 'html');
    $('runtimeNote').textContent = language === 'python' ? 'Python runs in a dedicated browser worker with Pyodide. The runtime downloads on first use.' : language === 'cpp' || language === 'java' ? 'C++ and Java require a Judge0-compatible endpoint configured in config.js. Source code is sent to that endpoint when you run it.' : language === 'html' ? 'The preview runs in a sandboxed iframe. Scripts are restricted to the preview.' : 'JavaScript runs in a sandboxed iframe, separate from your workspace.';
  }
  codeLanguage.addEventListener('change', () => { $('codeInput').value = codeSamples[codeLanguage.value]; updateCodeLanguage(); });
  $('resetCode').addEventListener('click', () => { $('codeInput').value = codeSamples[codeLanguage.value]; toast('Sample restored.'); });
  $('clearOutput').addEventListener('click', () => { $('codeOutput').textContent = ''; });
  $('codeInput').addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); runCode(); } });
  $('runCode').addEventListener('click', runCode);

  async function runCode() {
    const language = codeLanguage.value; const code = $('codeInput').value; const output = $('codeOutput');
    output.textContent = 'Running…'; $('runCode').disabled = true;
    try {
      if (language === 'html') {
        $('htmlPreview').srcdoc = code;
        output.textContent = 'Preview updated. Interact with the page in the preview panel.';
      } else if (language === 'javascript') {
        output.textContent = await runJavaScriptSandbox(code);
      } else if (language === 'python') {
        output.textContent = await runPythonSandbox(code);
      } else {
        output.textContent = await runJudge0(language, code);
      }
      addRecent(`${({ javascript: 'JavaScript', html: 'HTML', python: 'Python', cpp: 'C++', java: 'Java' })[language]} playground`, 'Code');
    } catch (error) {
      output.textContent = `Error\n${error?.message || String(error)}`;
    } finally { $('runCode').disabled = false; }
  }

  function runJavaScriptSandbox(code) {
    const frame = $('htmlPreview');
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const encodedCode = JSON.stringify(code).replace(/</g, '\\u003c');
    return new Promise((resolve) => {
      let lines = []; let finished = false;
      const finish = (message) => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        resolve(message || lines.join('\n') || 'Code ran successfully. No output was logged.');
      };
      const onMessage = (event) => {
        if (event.source !== frame.contentWindow || event.data?.__gradkitToken !== token) return;
        if (event.data.kind === 'line') lines.push(String(event.data.text));
        if (event.data.kind === 'done') finish();
      };
      window.addEventListener('message', onMessage);
      const timeout = setTimeout(() => {
        frame.srcdoc = '<!doctype html><title>Stopped</title>';
        finish('Execution stopped after 12 seconds. Check for an infinite loop or long-running task.');
      }, 12000);
      frame.srcdoc = `<!doctype html><meta charset="utf-8"><script>(async()=>{
        const token=${JSON.stringify(token)};
        const send=(kind,text)=>parent.postMessage({__gradkitToken:token,kind,text},'*');
        const show=(value)=>{if(typeof value==='string')return value;try{return JSON.stringify(value)}catch(_){return String(value)}};
        const safeConsole={log:(...a)=>send('line',a.map(show).join(' ')),info:(...a)=>send('line',a.map(show).join(' ')),warn:(...a)=>send('line','Warning: '+a.map(show).join(' ')),error:(...a)=>send('line','Error: '+a.map(show).join(' ')),debug:(...a)=>send('line',a.map(show).join(' '))};
        try{const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;const result=await new AsyncFunction('console',${encodedCode})(safeConsole);if(result!==undefined)send('line',show(result));}catch(error){send('line','Error: '+(error&&error.message||String(error)));}finally{send('done','');}
      })();<\/script>`;
    });
  }

  function stringifyOutput(value) {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.message;
    try { return JSON.stringify(value); } catch (_) { return String(value); }
  }

  function ensurePyodideWorker() {
    if (pyodideWorker && pyodidePromise) return pyodidePromise;
    pyodidePromise = new Promise((resolve, reject) => {
      try {
        pyodideWorker = new Worker('./python-worker.js');
        pyodideWorker.onmessage = (event) => {
          const data = event.data || {};
          if (data.type === 'ready') resolve();
          else if (data.type === 'init-error') reject(new Error(data.error || 'Python runtime failed to load.'));
          else if (data.type === 'result' && pyodidePending.has(data.id)) {
            const finish = pyodidePending.get(data.id); pyodidePending.delete(data.id);
            finish(data.ok ? (data.output || 'Code ran successfully. No output was printed.') : `Error\n${data.error}`);
          }
        };
        pyodideWorker.onerror = (event) => reject(new Error(event.message || 'Python worker failed.'));
      } catch (error) { reject(new Error(`Python worker could not start: ${error.message}`)); }
    });
    return pyodidePromise;
  }

  async function runPythonSandbox(code) {
    await ensurePyodideWorker();
    return new Promise((resolve) => {
      const id = ++pyodideRunId;
      pyodidePending.set(id, resolve);
      pyodideWorker.postMessage({ type: 'run', id, code });
      setTimeout(() => {
        if (pyodidePending.has(id)) {
          pyodidePending.delete(id);
          resolve('Python execution is taking too long. Check for an infinite loop or large computation.');
          pyodideWorker.terminate(); pyodideWorker = null; pyodidePromise = null;
        }
      }, 15000);
    });
  }

  function encodeBase64(text) { return btoa(unescape(encodeURIComponent(text))); }
  function decodeBase64(text) { return decodeURIComponent(escape(atob(text))); }

  async function runJudge0(language, source) {
    const config = window.GRADKIT_CONFIG || {};
    if (config.judge0ApiUrl?.includes('emkc.org/api/v2/piston')) {
      const response = await fetch(config.judge0ApiUrl.replace(/\/$/, '') + '/execute', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: language === 'cpp' ? 'c++' : 'java',
          version: '*',
          files: [{ name: language === 'java' ? 'Main.java' : 'main.cpp', content: source }],
          stdin: ''
        })
      });
      if (!response.ok) throw new Error(`Compiler request failed (${response.status}). The public compiler may be unavailable or rate-limited.`);
      const data = await response.json();
      const output = [data.run?.stdout, data.run?.stderr, data.compile?.stderr].filter(Boolean).join('\\n');
      return output || 'Program finished with no output.';
    }
    if (!config.judge0ApiUrl) throw new Error('Add a compiler endpoint to config.js to run C++ or Java.');
    const languageId = language === 'cpp' ? (config.judge0CppLanguageId || 54) : (config.judge0JavaLanguageId || 62);
    const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    if (config.judge0ApiKey) headers['X-RapidAPI-Key'] = config.judge0ApiKey;
    if (config.judge0Host) headers['X-RapidAPI-Host'] = config.judge0Host;
    const response = await fetch(`${config.judge0ApiUrl.replace(/\/$/, '')}/submissions?base64_encoded=true&wait=true`, {
      method: 'POST', headers,
      body: JSON.stringify({ language_id: languageId, source_code: encodeBase64(source), stdin: '' })
    });
    if (!response.ok) throw new Error(`Compiler request failed (${response.status}). Check the Judge0 endpoint, API key and CORS settings.`);
    const data = await response.json();
    const parts = [];
    if (data.stdout) parts.push(`OUTPUT\n${decodeBase64(data.stdout)}`);
    if (data.stderr) parts.push(`ERROR\n${decodeBase64(data.stderr)}`);
    if (data.compile_output) parts.push(`COMPILER\n${decodeBase64(data.compile_output)}`);
    if (!parts.length) parts.push(data.status?.description || 'No output returned.');
    if (data.time) parts.push(`\nTime: ${data.time}s`);
    return parts.join('\n\n');
  }

  $('saveSnippet').addEventListener('click', () => {
    const language = codeLanguage.value;
    const title = `${({ javascript: 'JavaScript', html: 'HTML', python: 'Python', cpp: 'C++', java: 'Java' })[language]} snippet ${new Date().toLocaleString()}`;
    workspace.snippets = [{ id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()), title, language, code: $('codeInput').value, at: new Date().toISOString() }, ...(workspace.snippets || [])].slice(0, 40);
    markSaving(); addRecent(title, 'Code'); toast('Snippet saved to your workspace.');
  });

  // PDF studio.
  const pdfModes = {
    merge: { eyebrow: 'COMBINE DOCUMENTS', title: 'Merge multiple PDFs', desc: 'Add files in the order you want them combined. Your originals are not changed.', accept: 'application/pdf', multiple: true, hint: 'Select two or more PDF files.', button: 'Merge PDFs', showRange: false },
    extract: { eyebrow: 'PICK THE PAGES YOU NEED', title: 'Extract selected pages', desc: 'Create a new PDF from a page range. Page numbers start at 1.', accept: 'application/pdf', multiple: false, hint: 'Select one PDF file.', button: 'Extract pages', showRange: true },
    text: { eyebrow: 'MAKE IT SEARCHABLE', title: 'Extract text from PDF', desc: 'Pull selectable text from your PDF into a plain text file.', accept: 'application/pdf', multiple: false, hint: 'Select one text-based PDF file.', button: 'Extract text', showRange: false },
    images: { eyebrow: 'EXPORT THE PAGES', title: 'Convert PDF pages to images', desc: 'Render each page as a PNG and download all pages in one ZIP.', accept: 'application/pdf', multiple: false, hint: 'Select one PDF file.', button: 'Convert to PNG', showRange: false },
    imgpdf: { eyebrow: 'BUILD A DOCUMENT', title: 'Turn images into a PDF', desc: 'Combine photos or scans into one PDF file.', accept: 'image/*', multiple: true, hint: 'Select one or more images.', button: 'Create PDF', showRange: false }
  };

  function setPdfMode(mode) {
    pdfMode = mode; const config = pdfModes[mode];
    document.querySelectorAll('[data-pdfmode]').forEach((tab) => tab.classList.toggle('active', tab.dataset.pdfmode === mode));
    $('pdfEyebrow').textContent = config.eyebrow; $('pdfTitle').textContent = config.title; $('pdfDescription').textContent = config.desc;
    $('pdfDropHint').textContent = config.hint; $('pdfFiles').accept = config.accept; $('pdfFiles').multiple = config.multiple;
    $('pdfRangeLabel').classList.toggle('hidden', !config.showRange); $('processPdf').innerHTML = `${config.button} <span>→</span>`;
    pdfFiles = []; renderPdfFiles(); $('pdfResult').textContent = '';
  }
  document.querySelectorAll('[data-pdfmode]').forEach((tab) => tab.addEventListener('click', () => setPdfMode(tab.dataset.pdfmode)));
  $('pdfDrop').addEventListener('click', () => $('pdfFiles').click());
  $('pdfFiles').addEventListener('change', (event) => { pdfFiles = Array.from(event.target.files || []); event.target.value = ''; renderPdfFiles(); });
  $('pdfDrop').addEventListener('dragover', (event) => { event.preventDefault(); $('pdfDrop').classList.add('dragover'); });
  $('pdfDrop').addEventListener('dragleave', () => $('pdfDrop').classList.remove('dragover'));
  $('pdfDrop').addEventListener('drop', (event) => { event.preventDefault(); $('pdfDrop').classList.remove('dragover'); const files = Array.from(event.dataTransfer.files || []); pdfFiles = files.filter((file) => pdfMode === 'imgpdf' ? file.type.startsWith('image/') : file.type === 'application/pdf'); renderPdfFiles(); });

  function renderPdfFiles() {
    $('pdfFileList').innerHTML = pdfFiles.map((file, index) => `<div class="file-row"><span class="file-badge">${pdfMode === 'imgpdf' ? 'IMG' : 'PDF'}</span><strong>${escapeHTML(file.name)}</strong><small>${formatSize(file.size)}</small><button data-remove-pdf="${index}" aria-label="Remove file">×</button></div>`).join('');
    $('pdfFileList').querySelectorAll('[data-remove-pdf]').forEach((button) => button.addEventListener('click', () => { pdfFiles.splice(Number(button.dataset.removePdf), 1); renderPdfFiles(); }));
    $('pdfFileCount').textContent = pdfFiles.length ? `${pdfFiles.length} file${pdfFiles.length === 1 ? '' : 's'} selected` : 'No files selected';
    const min = pdfMode === 'merge' ? 2 : 1;
    $('processPdf').disabled = pdfFiles.length < min;
  }

  function parsePageRange(text, count) {
    const pages = new Set();
    for (const token of text.split(',').map((item) => item.trim()).filter(Boolean)) {
      const match = token.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      if (!match) throw new Error(`Invalid page range: ${token}`);
      const start = Number(match[1]); const end = Number(match[2] || match[1]);
      if (start < 1 || end < start || end > count) throw new Error(`Page range ${token} is outside this PDF (1–${count}).`);
      for (let page = start; page <= end; page++) pages.add(page - 1);
    }
    if (!pages.size) throw new Error('Enter a page range, such as 1-3, 5.');
    return [...pages].sort((a, b) => a - b);
  }

  $('processPdf').addEventListener('click', processPdf);
  async function processPdf() {
    const button = $('processPdf'); const result = $('pdfResult');
    button.disabled = true; result.textContent = 'Working…';
    try {
      if (!window.PDFLib) throw new Error('The PDF library did not load. Refresh the page while online and try again.');
      const { PDFDocument } = window.PDFLib;
      if (pdfMode === 'merge') {
        if (pdfFiles.length < 2) throw new Error('Choose at least two PDF files.');
        const merged = await PDFDocument.create();
        for (const file of pdfFiles) {
          const source = await PDFDocument.load(await file.arrayBuffer());
          const pages = await merged.copyPages(source, source.getPageIndices()); pages.forEach((page) => merged.addPage(page));
        }
        const bytes = await merged.save(); downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'merged-document.pdf');
        result.textContent = `Done. ${pdfFiles.length} PDFs merged into one file.`; addRecent('Merged PDF document', 'PDF');
      } else if (pdfMode === 'extract') {
        const source = await PDFDocument.load(await pdfFiles[0].arrayBuffer());
        const indices = parsePageRange($('pdfPageRange').value, source.getPageCount());
        const output = await PDFDocument.create(); const pages = await output.copyPages(source, indices); pages.forEach((page) => output.addPage(page));
        const bytes = await output.save(); downloadBlob(new Blob([bytes], { type: 'application/pdf' }), `${safeFileName(pdfFiles[0].name.replace(/\.pdf$/i, ''))}-pages.pdf`);
        result.textContent = `Done. Exported ${indices.length} page${indices.length === 1 ? '' : 's'}.`; addRecent('Extracted PDF pages', 'PDF');
      } else if (pdfMode === 'text') {
        const text = await extractPdfText(pdfFiles[0]);
        if (!text.trim()) throw new Error('No selectable text was found. This PDF may contain scanned images; OCR is not included in this version.');
        downloadText(text, `${safeFileName(pdfFiles[0].name.replace(/\.pdf$/i, ''))}.txt`);
        result.textContent = `Done. Extracted ${text.length.toLocaleString()} characters.`; addRecent('PDF text extraction', 'PDF');
      } else if (pdfMode === 'images') {
        await renderPdfImages(pdfFiles[0]); result.textContent = 'Done. Page images are ready in a ZIP file.'; addRecent('PDF pages exported as images', 'PDF');
      } else if (pdfMode === 'imgpdf') {
        const output = await PDFDocument.create();
        for (const file of pdfFiles) {
          let data = await file.arrayBuffer(); let image;
          if (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name)) image = await output.embedJpg(data);
          else if (file.type === 'image/png' || /\.png$/i.test(file.name)) image = await output.embedPng(data);
          else { const png = await convertImageFileToPng(file); image = await output.embedPng(png); }
          const page = output.addPage([image.width, image.height]); page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
        }
        const bytes = await output.save(); downloadBlob(new Blob([bytes], { type: 'application/pdf' }), 'images-to-pdf.pdf');
        result.textContent = `Done. ${pdfFiles.length} image${pdfFiles.length === 1 ? '' : 's'} combined into a PDF.`; addRecent('Images converted to PDF', 'PDF');
      }
    } catch (error) { result.textContent = error.message || String(error); }
    finally { button.disabled = pdfFiles.length < (pdfMode === 'merge' ? 2 : 1); }
  }

  async function extractPdfText(file) {
    if (!window.pdfjsLib) throw new Error('PDF text library did not load.');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    const output = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i); const content = await page.getTextContent();
      output.push(`--- Page ${i} ---\n${content.items.map((item) => item.str).join(' ')}`);
    }
    return output.join('\n\n');
  }

  async function renderPdfImages(file) {
    if (!window.pdfjsLib || !window.JSZip) throw new Error('PDF image libraries did not load.');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    const zip = new JSZip();
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber); const viewport = page.getViewport({ scale: 1.7 });
      const canvas = document.createElement('canvas'); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      zip.file(`page-${String(pageNumber).padStart(3, '0')}.png`, blob);
    }
    const blob = await zip.generateAsync({ type: 'blob' }); downloadBlob(blob, `${safeFileName(file.name.replace(/\.pdf$/i, ''))}-pages.zip`);
  }

  function convertImageFileToPng(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file); const img = new Image();
      img.onload = () => { const canvas = document.createElement('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight; canvas.getContext('2d').drawImage(img, 0, 0); canvas.toBlob((blob) => { URL.revokeObjectURL(url); blob ? blob.arrayBuffer().then(resolve) : reject(new Error('Could not convert image.')); }, 'image/png'); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not read ${file.name}.`)); }; img.src = url;
    });
  }

  // Image studio.
  $('imageDrop').addEventListener('click', () => $('imageFile').click());
  $('imageFile').addEventListener('change', (event) => { const file = event.target.files?.[0]; if (file) loadImageFile(file); });
  $('imageDrop').addEventListener('dragover', (event) => { event.preventDefault(); $('imageDrop').classList.add('dragover'); });
  $('imageDrop').addEventListener('dragleave', () => $('imageDrop').classList.remove('dragover'));
  $('imageDrop').addEventListener('drop', (event) => { event.preventDefault(); $('imageDrop').classList.remove('dragover'); const file = Array.from(event.dataTransfer.files || []).find((item) => item.type.startsWith('image/')); if (file) loadImageFile(file); });

  function loadImageFile(file) {
    if (!file.type.startsWith('image/')) { toast('Choose an image file.'); return; }
    if (imageObjectUrl) URL.revokeObjectURL(imageObjectUrl);
    imageObjectUrl = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      imageOriginal = { file, img, width: img.naturalWidth, height: img.naturalHeight };
      $('imageWidth').value = img.naturalWidth; $('imageHeight').value = img.naturalHeight;
      $('imagePreview').innerHTML = ''; const preview = document.createElement('img'); preview.src = imageObjectUrl; preview.alt = 'Selected image'; $('imagePreview').appendChild(preview);
      $('imagePreviewName').textContent = file.name; $('imageEditorControls').classList.remove('hidden'); $('imageStats').textContent = `${img.naturalWidth} × ${img.naturalHeight}px · Original ${formatSize(file.size)}`;
      addRecent(`Image: ${file.name}`, 'Image');
    };
    img.onerror = () => toast('This image could not be opened in your browser.'); img.src = imageObjectUrl;
  }

  $('imageWidth').addEventListener('input', () => { if ($('lockAspect').checked && imageOriginal) $('imageHeight').value = Math.max(1, Math.round(Number($('imageWidth').value) * imageOriginal.height / imageOriginal.width)); });
  $('imageHeight').addEventListener('input', () => { if ($('lockAspect').checked && imageOriginal) $('imageWidth').value = Math.max(1, Math.round(Number($('imageHeight').value) * imageOriginal.width / imageOriginal.height)); });
  $('imageQuality').addEventListener('input', () => $('qualityValue').textContent = `${$('imageQuality').value}%`);
  $('downloadImage').addEventListener('click', async () => {
    if (!imageOriginal) return;
    const width = Number($('imageWidth').value); const height = Number($('imageHeight').value);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 12000 || height > 12000) { toast('Enter valid dimensions between 1 and 12,000 pixels.'); return; }
    const format = $('imageFormat').value; const quality = Number($('imageQuality').value) / 100;
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (format === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); }
    ctx.drawImage(imageOriginal.img, 0, 0, width, height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, format, quality));
    if (!blob) { toast('Could not export this image format.'); return; }
    const ext = format === 'image/jpeg' ? 'jpg' : format === 'image/png' ? 'png' : 'webp';
    downloadBlob(blob, `${safeFileName(imageOriginal.file.name.replace(/\.[^.]+$/, ''))}-${width}x${height}.${ext}`);
    $('imageStats').textContent = `${width} × ${height}px · Output ${formatSize(blob.size)} · ${Math.round(blob.size / imageOriginal.file.size * 100)}% of original`;
    toast('Image exported.');
  });

  // Document editor, Markdown preview and exports.
  function hydrateDocument() {
    $('docTitle').value = workspace.document?.title || 'Untitled notes';
    $('docContent').value = workspace.document?.content || '';
    updateDocumentPreview();
  }
  function renderMarkdownPreview(text) {
    if (!text.trim()) return '<span class="preview-placeholder">A clean page is a good place to start.</span>';
    let html = escapeHTML(text);
    html = html.replace(/^### (.*)$/gm, '<h3>$1</h3>').replace(/^## (.*)$/gm, '<h2>$1</h2>').replace(/^# (.*)$/gm, '<h1>$1</h1>');
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>');
    html = html.split(/\n{2,}/).map((part) => /^<h[1-3]>/.test(part) ? part : `<p>${part.replace(/\n/g, '<br>')}</p>`).join('');
    return html;
  }
  function updateDocumentPreview() {
    const content = $('docContent').value;
    $('markdownPreview').innerHTML = renderMarkdownPreview(content);
    const words = content.trim() ? content.trim().split(/\s+/).length : 0;
    $('docWordCount').textContent = `${words} words · ${content.length} characters`;
    workspace.document = { title: $('docTitle').value || 'Untitled notes', content };
    markSaving();
  }
  $('docTitle').addEventListener('input', updateDocumentPreview);
  $('docContent').addEventListener('input', updateDocumentPreview);
  $('downloadTxt').addEventListener('click', () => { downloadText($('docContent').value, `${safeFileName($('docTitle').value)}.txt`); addRecent($('docTitle').value || 'Text document', 'Document'); });
  $('downloadMd').addEventListener('click', () => { downloadText($('docContent').value, `${safeFileName($('docTitle').value)}.md`, 'text/markdown;charset=utf-8'); addRecent($('docTitle').value || 'Markdown document', 'Document'); });
  $('downloadDocx').addEventListener('click', async () => {
    try {
      if (!window.docx) throw new Error('DOCX export library did not load.');
      const { Document, Packer, Paragraph, TextRun } = window.docx;
      const lines = $('docContent').value.split('\n');
      const paragraphs = lines.map((line) => new Paragraph({ children: [new TextRun(line || ' ')] }));
      const doc = new Document({ sections: [{ properties: {}, children: [new Paragraph({ children: [new TextRun({ text: $('docTitle').value || 'Untitled notes', bold: true, size: 32 })] }), ...paragraphs] }] });
      const blob = await Packer.toBlob(doc); downloadBlob(blob, `${safeFileName($('docTitle').value)}.docx`); addRecent($('docTitle').value || 'Word document', 'Document');
    } catch (error) { toast(error.message || 'Could not export DOCX.'); }
  });
  $('openDocx').addEventListener('click', () => $('docxInput').click());
  $('docxInput').addEventListener('change', async (event) => {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      if (!window.mammoth) throw new Error('DOCX import library did not load.');
      const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      $('docTitle').value = file.name.replace(/\.docx$/i, ''); $('docContent').value = result.value; updateDocumentPreview(); addRecent(file.name, 'Document'); toast('DOCX text imported.');
    } catch (error) { toast(error.message || 'Could not import that DOCX file.'); }
    event.target.value = '';
  });

  // Student desk calculators.
  $('attendanceTarget').addEventListener('input', calculateAttendance);
  $('attended').addEventListener('input', calculateAttendance);
  $('totalClasses').addEventListener('input', calculateAttendance);
  function calculateAttendance() {
    const attended = Number($('attended').value); const total = Number($('totalClasses').value); const target = Number($('attendanceTarget').value) / 100;
    $('targetValue').textContent = `${Math.round(target * 100)}%`;
    if ($('attended').value === '' || $('totalClasses').value === '' || !Number.isFinite(attended) || !Number.isFinite(total) || attended < 0 || total < 0 || attended > total || total <= 0) { $('attendanceResult').textContent = '—'; $('attendanceAdvice').textContent = 'Enter attended classes up to the total, with total above zero.'; return; }
    workspace.studentDesk = { ...(workspace.studentDesk || {}), attended: $('attended').value, total: $('totalClasses').value, target: $('attendanceTarget').value }; markSaving();
    const percentage = attended / total * 100; $('attendanceResult').textContent = `${percentage.toFixed(2)}%`;
    if (percentage >= target * 100) {
      const bunks = Math.floor(attended / target - total + 1e-9);
      $('attendanceAdvice').textContent = bunks > 0 ? `You can miss ${bunks} more class${bunks === 1 ? '' : 'es'} and stay at or above ${Math.round(target * 100)}%.` : 'You are exactly at the target. Attend the next class to keep a buffer.';
    } else if (target >= 1) {
      $('attendanceAdvice').textContent = 'A 100% target cannot be reached after an absence. Attend every remaining class to improve your percentage.';
    } else {
      const required = Math.ceil((target * total - attended) / (1 - target));
      $('attendanceAdvice').textContent = `Attend the next ${required} consecutive class${required === 1 ? '' : 'es'} to reach ${Math.round(target * 100)}%.`;
    }
  }

  function addGradeRow(name = '', credits = '', grade = '') {
    const row = document.createElement('div'); row.className = 'grade-row';
    row.innerHTML = `<input type="text" placeholder="Subject" aria-label="Subject name" value="${escapeHTML(name)}"><input type="number" min="0" step="0.5" placeholder="4" aria-label="Credits" value="${escapeHTML(credits)}"><input type="number" min="0" max="10" step="0.1" placeholder="9" aria-label="Grade point" value="${escapeHTML(grade)}"><button type="button" aria-label="Remove subject">×</button>`;
    row.querySelectorAll('input').forEach((input) => input.addEventListener('input', calculateSGPA));
    row.querySelector('button').addEventListener('click', () => { row.remove(); calculateSGPA(); });
    $('gradeRows').appendChild(row); calculateSGPA();
  }
  $('addGradeRow').addEventListener('click', () => addGradeRow());
  function calculateSGPA() {
    let weighted = 0; let creditsTotal = 0; let valid = 0; let invalid = false;
    const gradeRows = [];
    $('gradeRows').querySelectorAll('.grade-row').forEach((row) => {
      const inputs = row.querySelectorAll('input'); const creditText = inputs[1].value; const gradeText = inputs[2].value;
      gradeRows.push({ name: inputs[0].value, credits: creditText, grade: gradeText });
      if (creditText === '' && gradeText === '') return;
      const credits = Number(creditText); const grade = Number(gradeText);
      if (!(credits > 0) || grade < 0 || grade > 10 || creditText === '' || gradeText === '') { invalid = true; return; }
      weighted += credits * grade; creditsTotal += credits; valid++;
    });
    $('sgpaResult').textContent = !valid || invalid ? '—' : (weighted / creditsTotal).toFixed(2);
    workspace.studentDesk = { ...(workspace.studentDesk || {}), gradeRows }; markSaving();
    $('sgpaDetails').textContent = invalid ? 'Check that every subject has valid credits and a grade from 0 to 10.' : valid ? `${creditsTotal} total credits across ${valid} subjects.` : 'Add your subject details.';
  }

  $('addSemester').addEventListener('click', () => {
    const sgpa = Number($('cgpaSgpa').value); const credits = Number($('cgpaCredits').value);
    if ($('cgpaSgpa').value === '' || $('cgpaCredits').value === '' || sgpa < 0 || sgpa > 10 || credits <= 0) { toast('Enter a GPA between 0 and 10 and positive credits.'); return; }
    semesterGrades.push({ sgpa, credits }); workspace.semesterGrades = semesterGrades; $('cgpaSgpa').value = ''; $('cgpaCredits').value = ''; renderSemesters(); markSaving();
  });
  function renderSemesters() {
    $('semesterRows').innerHTML = semesterGrades.map((item, index) => `<div class="semester-row"><span>Semester ${index + 1} · GPA ${item.sgpa.toFixed(2)} · ${item.credits} credits</span><button data-remove-semester="${index}" aria-label="Remove semester">×</button></div>`).join('');
    $('semesterRows').querySelectorAll('[data-remove-semester]').forEach((button) => button.addEventListener('click', () => { semesterGrades.splice(Number(button.dataset.removeSemester), 1); workspace.semesterGrades = semesterGrades; renderSemesters(); markSaving(); }));
    const credits = semesterGrades.reduce((sum, item) => sum + item.credits, 0); const weighted = semesterGrades.reduce((sum, item) => sum + item.sgpa * item.credits, 0);
    $('cgpaResult').textContent = credits ? (weighted / credits).toFixed(2) : '—'; $('cgpaDetails').textContent = credits ? `${semesterGrades.length} semesters · ${credits} total credits.` : 'Add semester results above.';
  }
  ['marksObtained', 'marksTotal'].forEach((id) => $(id).addEventListener('input', () => {
    const obtained = Number($('marksObtained').value); const total = Number($('marksTotal').value);
    if ($('marksObtained').value === '' || $('marksTotal').value === '' || total <= 0 || obtained < 0 || obtained > total) { $('marksResult').textContent = '—'; $('marksAdvice').textContent = 'Enter marks obtained and a valid total.'; return; }
    $('marksResult').textContent = `${(obtained / total * 100).toFixed(2)}%`; $('marksAdvice').textContent = `${obtained} out of ${total} marks.`;
    workspace.studentDesk = { ...(workspace.studentDesk || {}), marksObtained: $('marksObtained').value, marksTotal: $('marksTotal').value }; markSaving();
  }));

  // Developer utilities.
  const utilModes = {
    json: { title: 'JSON formatter', eyebrow: 'FORMAT & VALIDATE', desc: 'Paste JSON to format it neatly or check for syntax errors.', placeholder: '{\n  "student": "you",\n  "semester": 6\n}', button: 'Format JSON →' },
    base64: { title: 'Base64 encoder / decoder', eyebrow: 'ENCODE OR DECODE', desc: 'Convert plain text to Base64 or decode a Base64 string.', placeholder: 'Enter text or Base64 here…', button: 'Encode to Base64 →' },
    url: { title: 'URL encoder / decoder', eyebrow: 'URL SAFE TEXT', desc: 'Encode query values or decode URL-encoded text.', placeholder: 'Enter text or URL-encoded value…', button: 'Encode URL →' },
    text: { title: 'Word counter', eyebrow: 'COUNT & REVIEW', desc: 'Check words, characters, sentences and estimated reading time.', placeholder: 'Paste your assignment, abstract or notes…', button: 'Count words →' }
  };
  let utilityMode = 'json'; let utilityLastOutput = '';
  function setUtilityMode(mode) {
    utilityMode = mode; const config = utilModes[mode];
    document.querySelectorAll('[data-util]').forEach((tab) => tab.classList.toggle('active', tab.dataset.util === mode));
    $('utilityTitle').textContent = config.title; $('utilityEyebrow').textContent = config.eyebrow; $('utilityDescription').textContent = config.desc; $('utilityInput').placeholder = config.placeholder; $('utilityInput').value = ''; $('utilityOutput').value = ''; $('utilityStatus').textContent = 'Ready when you are.'; $('utilityRun').textContent = config.button; utilityLastOutput = '';
  }
  document.querySelectorAll('[data-util]').forEach((tab) => tab.addEventListener('click', () => setUtilityMode(tab.dataset.util)));
  $('utilityRun').addEventListener('click', () => {
    const value = $('utilityInput').value;
    try {
      if (utilityMode === 'json') utilityLastOutput = JSON.stringify(JSON.parse(value), null, 2);
      else if (utilityMode === 'base64') {
        const candidate = value.trim();
        try {
          if (/^[A-Za-z0-9+/]*={0,2}$/.test(candidate) && candidate.length % 4 !== 1) { utilityLastOutput = decodeBase64(candidate); $('utilityStatus').textContent = 'Decoded Base64 text.'; }
          else throw new Error('Not Base64');
        } catch (_) { utilityLastOutput = encodeBase64(value); $('utilityStatus').textContent = 'Encoded text to Base64.'; }
      }
      else if (utilityMode === 'url') {
        if (/%[0-9a-f]{2}/i.test(value)) { utilityLastOutput = decodeURIComponent(value.replace(/\+/g, ' ')); $('utilityStatus').textContent = 'Decoded URL text.'; }
        else { utilityLastOutput = encodeURIComponent(value); $('utilityStatus').textContent = 'Encoded URL text.'; }
      }
      else {
        const words = value.trim() ? value.trim().split(/\s+/).length : 0; const chars = value.length; const noSpaces = value.replace(/\s/g, '').length; const sentences = value.trim() ? (value.match(/[.!?]+(?=\s|$)/g) || []).length : 0; const minutes = Math.max(1, Math.ceil(words / 200));
        utilityLastOutput = `Words: ${words}\nCharacters: ${chars}\nCharacters (no spaces): ${noSpaces}\nSentences: ${sentences}\nEstimated reading time: ${minutes} min`;
        $('utilityStatus').textContent = 'Text statistics ready.';
      }
      $('utilityOutput').value = utilityLastOutput;
      if (utilityMode === 'json') $('utilityStatus').textContent = 'Valid JSON · formatted successfully.';
    } catch (error) { utilityLastOutput = ''; $('utilityOutput').value = ''; $('utilityStatus').textContent = `Invalid input: ${error.message}`; }
  });
  $('utilityCopy').addEventListener('click', async () => {
    const text = utilityLastOutput || $('utilityOutput').value;
    if (!text) { toast('There is no result to copy.'); return; }
    try { await navigator.clipboard.writeText(text); toast('Copied to clipboard.'); } catch (_) { $('utilityOutput').focus(); $('utilityOutput').select(); toast('Select the result and copy it.'); }
  });

  // Saved work view.
  function renderSavedWork() {
    const list = $('savedWorkList'); const snippets = workspace.snippets || [];
    if (!snippets.length && !workspace.document?.content) { list.innerHTML = '<div class="empty-state"><span class="empty-icon">⌁</span><strong>Nothing saved here yet.</strong><p>Save code snippets or keep a note in the document editor.</p></div>'; return; }
    const docs = workspace.document?.content ? [{ title: workspace.document.title || 'Untitled notes', type: 'Document', at: new Date().toISOString() }] : [];
    list.innerHTML = [...snippets.map((item) => ({ ...item, type: 'Code snippet' })), ...docs].map((item, index) => `<div class="saved-item"><span class="saved-icon">${item.type === 'Code snippet' ? '&lt;/&gt;' : '▱'}</span><div class="saved-info"><strong>${escapeHTML(item.title)}</strong><small>${escapeHTML(item.type)} · ${new Date(item.at).toLocaleString()}</small></div><button data-open-saved="${index}">${item.type === 'Code snippet' ? 'Open' : 'Edit'} ↗</button></div>`).join('');
    list.querySelectorAll('[data-open-saved]').forEach((button) => button.addEventListener('click', () => {
      const index = Number(button.dataset.openSaved);
      if (index < snippets.length) { const snippet = snippets[index]; codeLanguage.value = snippet.language; $('codeInput').value = snippet.code; updateCodeLanguage(); navigate('code'); }
      else { hydrateDocument(); navigate('docs'); }
    }));
  }

  function init() {
    initCloud(); renderAccount(); renderRecent(); hydrateDocument();
    const studentDesk = workspace.studentDesk || {};
    $('attended').value = studentDesk.attended ?? '42'; $('totalClasses').value = studentDesk.total ?? '50'; $('attendanceTarget').value = studentDesk.target ?? '75';
    $('marksObtained').value = studentDesk.marksObtained ?? ''; $('marksTotal').value = studentDesk.marksTotal ?? '';
    calculateAttendance();
    const savedGradeRows = Array.isArray(studentDesk.gradeRows) && studentDesk.gradeRows.length ? studentDesk.gradeRows : [{ name: 'Mathematics', credits: 4, grade: 9 }, { name: 'Programming', credits: 3, grade: 10 }, { name: '', credits: '', grade: '' }, { name: '', credits: '', grade: '' }];
    savedGradeRows.forEach((row) => addGradeRow(row.name, row.credits, row.grade));
    renderSemesters(); updateCodeLanguage(); setPdfMode('merge'); setUtilityMode('json');
    if (!workspace.profile) setTimeout(openAccountModal, 500);
  }

  init();
})();
