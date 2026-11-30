import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../main-chat-models.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const gemini = { id: 'gemini-4-hydrogen' };
const alice = { id: 'alice' };
const trusted = { isTrusted: true };
const settle = () => new Promise(setImmediate);

class Element {
  constructor() {
    this.children = [];
    this.handlers = {};
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.classList = { contains: name => name === 'active' };
    this.hidden = true;
    this.value = '';
    this.textContent = '';
  }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  append(...nodes) { nodes.forEach(node => { node.parent = this; this.children.push(node); }); }
  replaceChildren() { this.children.length = 0; }
  remove() { this.parent.children = this.parent.children.filter(node => node !== this); }
  setAttribute(key, value) { this.attributes[key] = value; }
  focus() {}
  set innerHTML(_) { assert.fail('Preview model content must stay inert'); }
}

function setup({ models = [gemini] } = {}) {
  let account = alice;
  let accountListener;
  let request;
  const requests = [];
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const bridge = {
    uiKey: () => account?.id || 'guest',
    current: () => account,
    isCurrent: owner => owner === account,
    async listModels() { return models; },
    sendGemini(owner, messages, signal, onChunk) {
      requests.push({ owner, messages: Array.from(messages, item => ({ ...item })) });
      return new Promise((resolve, reject) => { request = { resolve, reject, signal, onChunk }; });
    },
    subscribe(fn) { accountListener = fn; },
  };
  const window = { avaCompanionChatBridge: bridge, addEventListener() {} };
  const document = {
    documentElement: new Element(), getElementById: element, createElement: () => new Element(), addEventListener() {},
  };
  vm.runInNewContext(source, {
    window, document, AbortController, MutationObserver: class { observe() {} },
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
  });
  const composer = element('inputBox');
  return {
    element, requests, composer, send: window.synMainChatModels.send,
    chooseGemini: () => element('synChatModelGemini').handlers.click(),
    chooseQwen: () => element('synChatModelQwen').handlers.click(),
    type(value) { composer.value = value; composer.handlers.input(trusted); },
    changeAccount(value) { account = value; accountListener(); },
    get request() { return request; },
  };
}

test('the desktop Models tab is outside the original composer and uses its trusted Send and Enter', () => {
  assert.match(html, /id="synChatModels"[\s\S]*?id="chatContainer"[\s\S]*?class="input-area"/);
  assert.match(html, /class="send-btn" onclick="sendMessage\(event\)"/);
  assert.match(html, /function handleKey\(e\)\{[^\n]*sendMessage\(e\)/);
  assert.match(html, /async function sendMessage\(event\)\{\s+if\(window\.synMainChatModels&&window\.synMainChatModels\.active\(\)\)return window\.synMainChatModels\.send\(event,pendingAttachments\.length\);/);
});

test('Gemini sends only typed sample prompts and its own successful history, then restores the existing draft', async () => {
  const f = setup();
  await settle();
  assert.equal(f.element('synChatModels').hidden, false);
  f.composer.value = 'Existing private draft';
  f.chooseGemini();
  assert.equal(f.composer.value, '');
  f.composer.value = 'Programmatically staged text';
  await f.send(trusted, 0);
  assert.equal(f.requests.length, 0);
  f.type('First sample');
  await f.send({ isTrusted: false }, 0);
  await f.send(trusted, 1);
  assert.equal(f.requests.length, 0);
  const first = f.send(trusted, 0);
  f.request.onChunk('<b>literal output');
  f.request.resolve('<b>literal output</b>');
  await first;
  f.type('Follow-up');
  const followUp = f.send(trusted, 0);
  assert.deepEqual(f.requests[1].messages, [
    { role: 'user', content: 'First sample' },
    { role: 'assistant', content: '<b>literal output</b>' },
    { role: 'user', content: 'Follow-up' },
  ]);
  f.chooseQwen();
  assert.equal(f.request.signal.aborted, true);
  f.request.resolve('Late response');
  await followUp;
  assert.equal(f.composer.value, 'Existing private draft');
  assert.equal(f.element('synChatModelMessages').children.length, 0);
});

test('a provider limit keeps the sample ready and Qwen fallback requires a click', async () => {
  const f = setup();
  await settle();
  f.chooseGemini();
  f.type('Sample to retain');
  const request = f.send(trusted, 0);
  f.request.reject(new Error('Gemini reached its daily limit.'));
  await request;
  assert.match(f.element('synChatModelStatus').textContent, /daily limit/);
  assert.equal(f.composer.value, 'Sample to retain');
  assert.equal(f.element('synChatModelToggle').textContent, 'Models · Gemini');
  f.element('synChatModelRecover').onclick();
  assert.equal(f.composer.value, 'Sample to retain');
  assert.equal(f.element('synChatModelToggle').textContent, 'Models');
  assert.equal(f.requests.length, 1);
});

test('account changes cancel Gemini and do not carry private drafts to the next account', async () => {
  const f = setup();
  await settle();
  f.composer.value = 'Existing private draft';
  f.chooseGemini();
  f.type('First account sample');
  const pending = f.send(trusted, 0);
  f.changeAccount(null);
  assert.equal(f.request.signal.aborted, true);
  assert.equal(f.element('synChatModels').hidden, true);
  assert.equal(f.composer.value, '');
  f.request.resolve('Late response');
  await pending;
  assert.equal(f.element('synChatModelMessages').children.length, 0);
});
