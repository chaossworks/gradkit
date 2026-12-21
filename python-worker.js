/* Python runs in a dedicated Web Worker. It cannot access the page DOM or localStorage. */
importScripts('https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.js');

let pyodide = null;

(async () => {
  try {
    pyodide = await loadPyodide();
    self.postMessage({ type: 'ready' });
  } catch (error) {
    self.postMessage({ type: 'init-error', error: error?.message || String(error) });
  }
})();

self.onmessage = async (event) => {
  const { type, id, code } = event.data || {};
  if (type !== 'run' || !pyodide) return;
  const output = [];
  pyodide.setStdout({ batched: (value) => output.push(value) });
  pyodide.setStderr({ batched: (value) => output.push(value) });
  try {
    await pyodide.runPythonAsync(code);
    self.postMessage({ type: 'result', id, ok: true, output: output.join('\n') });
  } catch (error) {
    self.postMessage({ type: 'result', id, ok: false, error: error?.message || String(error) });
  }
};
