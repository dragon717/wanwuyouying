import worldUrl from '../../server/target/wasm32-unknown-unknown/release/wanwuyouying_server.wasm?url';

const saveKey = 'wanwuyouying-world';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
let engine;

async function loadEngine() {
  const response = await fetch(worldUrl, { signal: AbortSignal.timeout(7000) });
  if (!response.ok) throw new Error('暂时无法打开画卷，请刷新再试。');
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
  return instance.exports;
}

export async function request(event, signal) {
  const wasm = await (engine ??= loadEngine().catch((error) => {
    engine = undefined;
    throw error;
  }));
  return navigator.locks.request(saveKey, { signal }, () => {
    const saved = localStorage.getItem(saveKey) ?? 'null';
    const input = encoder.encode(`[${saved},${JSON.stringify(event ?? null)}]`);
    const address = wasm.prepare_input(input.length);
    new Uint8Array(wasm.memory.buffer, address, input.length).set(input);
    const size = wasm.play_world(Date.now());
    const result = JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, wasm.result_address(), size)));
    if (result.error) throw new Error(result.error);
    const [changed, state] = result;
    if (changed) localStorage.setItem(saveKey, JSON.stringify(state));
    return state;
  });
}
