export async function request(event, signal) {
  const response = await fetch(event ? '/api/event' : '/api/state', {
    ...(event && { method: 'POST', body: JSON.stringify(event), headers: { 'Content-Type': 'application/json' } }),
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error ?? '暂时连不上山水，请再试一次。');
  }
  return response.json();
}
