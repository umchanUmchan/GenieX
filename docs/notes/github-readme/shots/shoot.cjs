// README 화면 사진: Tauri 부분은 흉내 내고, 문서와 답은 지어낸 예시를 쓴다.
const { chromium } = require('playwright');
const catalog = require('<work>/GenieX/src-tauri/models.catalog.json');
const out = __dirname + '/out/';

const blocks = [
  ['h', '디자인 용역 계약서'],
  ['h', '제3조 (계약 금액)'],
  ['t', '계약 금액은 38,500,000원으로 하며, 계약금 30%, 중도금 40%, 잔금 30%로 나누어 지급한다.'],
  ['h', '제5조 (지급 시기)'],
  ['t', '중도금 15,400,000원은 중간 시안 승인일로부터 10일 이내에 지급한다.'],
  ['t', '잔금은 최종 결과물 검수가 끝난 날로부터 14일 이내에 지급한다.'],
  ['h', '제7조 (지체상금)'],
  ['t', '납품이 늦어지면 하루마다 계약 금액의 0.15%를 지체상금으로 낸다.'],
].map(([k, text], i) => ({ kind: k === 'h' ? 'heading' : 'text', text, page: 1 + (i >> 2) }));
const DOC = { document: { pages: 3, chars: 1200, hiddenChars: 0, incomplete: false, unreadPages: [], blocks }, error: null };

const file = (id, name, place, d) => ({ id, name, path: 'X:\\' + name, place, modified: Date.parse(d) });
const hits = [
  { head: '제11장 장비와 보안', text: '노트북은 4년마다 바꾼다. 잃어버리면 24시간 이내에 정보보안팀에 알려야 한다.', page: 7, seq: 11, title: '직원 안내서', file: file(1, '직원 안내서.docx', '업무 자료 › 인사', '2026-03-02'), closeness: 0.61 },
  { head: '제4장 원격 근무', text: '원격 근무를 할 때는 VPN을 켜고 접속한다. 공용 와이파이만으로는 업무 시스템에 들어가지 않는다.', page: 3, seq: 4, title: '원격 근무 지침', file: file(2, '원격 근무 지침.hwpx', '업무 자료 › 총무', '2026-09-14'), closeness: 0.52 },
];
const folder = { id: 1, path: 'X:\\업무 자료', name: '업무 자료', paused: false, missing: false, total: 412, read: 412, failed: 0, understood: 412 };
const library = { folders: [folder], problemCount: 0, problems: [], bytes: 8.2 * 1048576, meaning: 'ready', secondsLeft: null, tooMany: false, maxFiles: 5000, reading: false };
const M = (name, gb, vision) => ({ id: 'local-gguf/' + name, fileName: name + '.gguf', path: '', sizeGb: gb, vision });

async function open({ ggufs, replies = [], w = 1180, h = 720 }) {
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('CONSOLE', m.text().slice(0, 300)));
  await page.exposeFunction('__be', async (cmd) => {
    if (cmd === 'document_pick') return { name: '디자인 용역 계약서.hwpx', path: 'X:\\디자인 용역 계약서.hwpx' };
    if (cmd === 'document_read_path') return DOC;
    if (cmd === 'library_status') return library;
    if (cmd === 'library_search') return { hits, byMeaning: true };
    if (cmd === 'reply') return replies.shift() ?? '';
    return null;
  });
  await page.addInitScript(({ ggufs, catalog }) => {
    localStorage.setItem('geniex-studio.settings.v1', JSON.stringify({ uiMode: 'beginner', language: 'ko', theme: 'light', activeModelId: ggufs[0]?.id ?? '', activeModelLane: 'llama_cpp / x64', autoUpdateCheck: false, enableThink: false }));
    window.isTauri = true;
    let id = 1;
    const sessions = [];
    const saved = [];
    const now = Math.floor(Date.now() / 1000);
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => id++, unregisterCallback() {},
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke: async (cmd, args) => {
        if ((cmd.startsWith('document_') && cmd !== 'document_open') || cmd.startsWith('library_')) return window.__be(cmd);
        switch (cmd) {
          case 'get_hardware_info': return { osName: 'Windows', osVersion: '', arch: 'x86_64', isWosArm64: false, osRelease: null, cpuBrand: 'CPU', physicalCores: 8, logicalCores: 16, cpuFeatures: [], totalRamGb: 31.7, usedRamGb: 10.2, adapters: [], geniexDetected: false, geniexPath: null, x64RuntimeDir: '', x64RuntimeReady: true };
          case 'runtime_status': return { x64: { ready: true, runtimeDir: '', modelsDir: '', ggufs }, geniex: { detected: false, path: null, serving: false }, remote: { connected: false, baseUrl: null, authenticated: false }, remoteHost: { active: false, port: null, pin: null, addresses: [] } };
          case 'store_snapshot': return { catalog, platform: 'x64', modelsDir: '', ggufs, geniexFound: false, geniexModels: null, geniexError: null };
          case 'model_capabilities': return { vision: true, audio: false, reason: '' };
          case 'stt_status': return { ready: true, runtimeReady: true, modelReady: true, models: [] };
          case 'db_list_sessions': return sessions;
          case 'db_create_session': sessions.unshift({ id: args.id, title: args.title, modelId: '', target: 'x64', createdAt: now, updatedAt: now, messageCount: 2, lastTtftMs: null }); return;
          case 'db_save_message': saved.push(args.message); return;
          case 'db_load_messages': return saved.filter((m) => m.sessionId === args.sessionId);
          case 'stream_chat': {
            const c = { token: '', reasoning: '', done: false, ttftMs: 900, decodeTps: 12, promptTps: 80, engineBadge: 'llama.cpp', totalTokens: 50, promptTokens: 900, cachedTokens: 0, engineBuild: null, truncated: false, error: null };
            const text = await window.__be('reply');
            args.onChunk.onmessage({ ...c, token: text });
            args.onChunk.onmessage({ ...c, done: true });
            return;
          }
          case 'plugin:event|listen': return 1;
          case 'plugin:app|version': return '0.5.0';
          case 'telemetry_sample': throw 'no';
          default: return null;
        }
      },
    };
  }, { ggufs, catalog });
  await page.goto('http://localhost:1420/');
  await page.waitForTimeout(2000);
  const btn = (name, exact = true) => page.getByRole('button', { name, exact });
  const ask = async (q) => { const box = page.locator('textarea').last(); await box.fill(q); await box.press('Enter'); await page.waitForTimeout(1200); };
  const shot = async (name) => { await page.mouse.move(0, 0); await page.evaluate(() => document.activeElement?.blur()); await page.waitForTimeout(400); await page.screenshot({ path: out + name + '.png' }); };
  return { b, page, btn, ask, shot };
}

const qwen = M('Qwen3.5-4B-Q4_0', 3.3, true);
const J = {
  async document() {
    const u = await open({ ggufs: [qwen], replies: ['중도금은 **15,400,000원**이며, 중간 시안 승인일로부터 10일 이내에 지급합니다. [3]'] });
    await u.btn('문서').click();
    await u.page.waitForTimeout(600);
    await u.ask('중도금은 얼마이고 언제 지급하나요?');
    await u.shot('document-answer');
    await u.b.close();
  },
  async library() {
    const u = await open({ ggufs: [qwen], replies: ['노트북을 잃어버리면 **24시간 이내에** 정보보안팀에 알려야 합니다. [1]'] });
    await u.btn('내 문서').first().click();
    await u.page.waitForTimeout(600);
    await u.btn('물어보기').click();
    await u.page.waitForTimeout(400);
    await u.ask('노트북을 잃어버리면 언제까지 신고해야 해?');
    await u.shot('my-documents');
    await u.b.close();
  },
  async models() {
    const u = await open({ ggufs: [] });
    await u.btn('모델').first().click();
    await u.page.waitForTimeout(800);
    await u.shot('models');
    await u.b.close();
  },
};
(async () => { for (const k of process.argv.slice(2)) { console.log('##', k); await J[k](); } })();
