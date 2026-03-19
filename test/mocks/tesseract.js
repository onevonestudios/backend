/**
 * Mock for tesseract.js in e2e tests.
 * Avoids loading native bindings which can fail on some platforms (e.g. deploy server).
 */
function createWorker() {
  return Promise.resolve({
    loadLanguage: () => Promise.resolve(),
    initialize: () => Promise.resolve(),
    setParameters: () => Promise.resolve(),
    recognize: () =>
      Promise.resolve({
        data: { text: '', confidence: 0, words: [] },
      }),
    terminate: () => Promise.resolve(),
  });
}

module.exports = { createWorker };
