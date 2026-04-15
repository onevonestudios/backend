/**
 * Stub for @anthropic-ai/sdk in e2e tests.
 * Lets the Nest app graph load without installing or resolving the real SDK on CI/deploy hosts.
 */
class Anthropic {
  constructor(_options) {
    this.messages = {
      create: async () => ({
        content: [{ type: 'text', text: '{"found":false}' }],
      }),
    };
  }
}

module.exports = Anthropic;
module.exports.default = Anthropic;
