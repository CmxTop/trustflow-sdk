import { NETWORKS, fetchNetworkPassphrase, validateNetworkPassphrase } from '../src/stellar/network';

const RPC_URL = NETWORKS.TESTNET.rpcUrl;
const TESTNET_PASSPHRASE = NETWORKS.TESTNET.passphrase;

function mockFetch(response: { ok: boolean; status?: number; body?: unknown }): jest.SpyInstance {
  return jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: response.ok,
    status: response.status ?? (response.ok ? 200 : 500),
    json: async () => response.body,
  } as Response);
}

afterEach(() => jest.restoreAllMocks());

describe('fetchNetworkPassphrase', () => {
  it('returns the passphrase from a well-formed RPC response', async () => {
    mockFetch({
      ok: true,
      body: { jsonrpc: '2.0', id: 1, result: { passphrase: TESTNET_PASSPHRASE, protocolVersion: 21 } },
    });

    const passphrase = await fetchNetworkPassphrase(RPC_URL);
    expect(passphrase).toBe(TESTNET_PASSPHRASE);
  });

  it('calls the RPC with method getNetwork', async () => {
    const spy = mockFetch({
      ok: true,
      body: { jsonrpc: '2.0', id: 1, result: { passphrase: TESTNET_PASSPHRASE } },
    });

    await fetchNetworkPassphrase(RPC_URL);

    const [, init] = spy.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { method: string };
    expect(body.method).toBe('getNetwork');
  });

  it('throws when the HTTP response is not ok', async () => {
    mockFetch({ ok: false, status: 503 });

    await expect(fetchNetworkPassphrase(RPC_URL)).rejects.toThrow('HTTP 503');
  });

  it('throws when result.passphrase is missing from the response', async () => {
    mockFetch({ ok: true, body: { jsonrpc: '2.0', id: 1, result: {} } });

    await expect(fetchNetworkPassphrase(RPC_URL)).rejects.toThrow('missing result.passphrase');
  });

  it('throws when fetch itself rejects (e.g. network down)', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(fetchNetworkPassphrase(RPC_URL)).rejects.toThrow('network request failed');
  });

  it('throws with a timeout message when the request is aborted', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(
      Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
    );

    await expect(fetchNetworkPassphrase(RPC_URL, 1)).rejects.toThrow('timed out');
  });
});

describe('validateNetworkPassphrase', () => {
  it('returns match: true when live passphrase equals expected', async () => {
    mockFetch({
      ok: true,
      body: { jsonrpc: '2.0', id: 1, result: { passphrase: TESTNET_PASSPHRASE } },
    });

    const result = await validateNetworkPassphrase(RPC_URL, TESTNET_PASSPHRASE);
    expect(result).toEqual({ match: true });
  });

  it('returns match: false with both passphrases when they differ', async () => {
    const stalePassphrase = 'Test SDF Network ; January 2020';
    mockFetch({
      ok: true,
      body: { jsonrpc: '2.0', id: 1, result: { passphrase: TESTNET_PASSPHRASE } },
    });

    const result = await validateNetworkPassphrase(RPC_URL, stalePassphrase);
    expect(result).toEqual({
      match: false,
      livePassphrase: TESTNET_PASSPHRASE,
      expectedPassphrase: stalePassphrase,
    });
  });

  it('propagates fetch errors', async () => {
    mockFetch({ ok: false, status: 500 });

    await expect(validateNetworkPassphrase(RPC_URL, TESTNET_PASSPHRASE)).rejects.toThrow('HTTP 500');
  });
});
