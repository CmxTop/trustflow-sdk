import {
  createMockTrustFlowClient,
  createMockEscrowClient,
  createMockJurorClient,
  createMockHorizonServer,
  createMockSorobanServer,
  MockWalletAdapter,
  buildMockEscrow,
  buildMockEscrowState,
  buildMockContractEvent,
  isValidScVal,
  toBeValidScVal,
} from "../src/testing/index";
import { TrustFlowClient } from "../src/client";
import { xdr } from "@stellar/stellar-sdk";

expect.extend({ toBeValidScVal });

describe("Testing Kit Subpath (#240)", () => {
  const contractId = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
  const address = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

  it("supports dependency injection of mock Horizon and Soroban servers", async () => {
    const mockHorizon = createMockHorizonServer({ balanceXLM: "1234.5" });
    const mockSoroban = createMockSorobanServer({ minResourceFee: "20000" });

    const client = new TrustFlowClient({
      contractId,
      horizonServer: mockHorizon as any,
      rpcServer: mockSoroban as any,
    });

    const balance = await client.getBalance(address);
    expect(balance).toBe("1234.5");
    const spy = jest.spyOn(mockHorizon, "loadAccount");
    const balance2 = await client.getBalance(address);
    expect(balance2).toBe("1234.5");
    expect(spy).toHaveBeenCalledWith(address);

    const sorobanServer = client.getSorobanServer();
    expect(sorobanServer).toBe(mockSoroban);
  });

  it("provides MockWalletAdapter with standard signing methods", async () => {
    const adapter = new MockWalletAdapter(address);
    expect(await adapter.isConnected()).toBe(true);
    expect(await adapter.getPublicKey()).toBe(address);
    expect(await adapter.connect()).toBe(address);

    const signed = await adapter.signTransaction("AAAA-tx-xdr");
    expect(signed).toBe("AAAA-tx-xdr");

    const authSigned = await adapter.signAuthEntry("AAAA-auth-xdr");
    expect(authSigned).toBe("AAAA-auth-xdr");

    await adapter.disconnect();
    expect(await adapter.isConnected()).toBe(false);
  });

  it("builds typed fixtures for Escrow, EscrowState, and ContractEvents", () => {
    const escrow = buildMockEscrow({ amount: 500n });
    expect(escrow.amount).toBe(500n);
    expect(escrow.id).toBe("mock-escrow-1");

    const state = buildMockEscrowState({ status: "disputed" });
    expect(state.status).toBe("disputed");
    expect(state.params.depositor).toBe(address);

    const event = buildMockContractEvent({ type: "escrow.released" });
    expect(event.type).toBe("escrow.released");
    expect(event.blockNumber).toBe(100);
  });

  it("validates ScVal structure with isValidScVal and custom matcher", () => {
    const valid = xdr.ScVal.scvU32(42);
    expect(isValidScVal(valid)).toBe(true);
    expect(isValidScVal("not-an-scval")).toBe(false);

    expect(valid).toBeValidScVal();
  });

  it("allows error simulation on mock Horizon server for testing failure paths (#627)", async () => {
    const mockHorizon = createMockHorizonServer({ balanceXLM: "1000" });
    const client = new TrustFlowClient({
      contractId,
      horizonServer: mockHorizon as any,
      retry: { retries: 0 },
    });

    // Test normal operation
    let balance = await client.getBalance(address);
    expect(balance).toBe("1000");

    // Simulate an error on subsequent calls
    mockHorizon.setError(new Error("Network failure"));

    await expect(mockHorizon.loadAccount(address)).rejects.toThrow("Network failure");

    // Expect getBalance to propagate the error as BALANCE_FETCH_ERROR wrapping the root cause
    try {
      balance = await client.getBalance(address);
      throw new Error("should have thrown");
    } catch (err: any) {
      expect(err.code).toBe("BALANCE_FETCH_ERROR");
      const rootCause = err.cause?.cause ?? err.cause;
      expect(rootCause?.message ?? err.message).toContain("Network failure");
    }

    // Clear the error and verify normal operation resumes
    mockHorizon.clearError();
    balance = await client.getBalance(address);
    expect(balance).toBe("1000");
  });
});

describe("Type-safe client mocks (#796)", () => {
  const depositor = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const beneficiary = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";

  describe("createMockTrustFlowClient", () => {
    it("provides deterministic defaults for all public properties and methods", async () => {
      const client = createMockTrustFlowClient();

      expect(client.network).toBe("TESTNET");
      expect(client.contractId).toMatch(/^C[A-Z2-7]{55}$/);
      expect(client.rpcUrl).toContain("https://");
      expect(client.horizonUrl).toContain("https://");
      expect(client.getNetworkPassphrase()).toBe(client.networkPassphrase);
      expect(client.getLogger()).toBeDefined();
      expect(client.storage).toBeDefined();
      expect(client.accounts).toBeDefined();
      expect(client.activeAccount).toBeNull();
      expect(client.getServer()).toBeDefined();
      expect(client.getSorobanServer()).toBeDefined();
      expect(client.getRpcHeaders()).toEqual({ "Content-Type": "application/json" });

      // Connection lifecycle
      expect(client.isConnected()).toBe(false);
      expect(() => client.ensureConnected()).toThrow("not connected");
      await client.connect();
      expect(client.isConnected()).toBe(true);
      expect(() => client.ensureConnected()).not.toThrow();

      // Network switching resets connected state
      client.switchNetwork("MAINNET");
      expect(client.network).toBe("MAINNET");
      expect(client.isConnected()).toBe(false);
      expect(() => client.switchNetwork("INVALID" as any)).toThrow("Unsupported network");

      // Environment & API checks
      const env = client.getEnvironment();
      expect(env.supported).toBe(true);
      expect(() => client.assertCryptoSupport("sign")).not.toThrow();
      const compat = await client.verifyApiCompatibility();
      expect(compat).toEqual({
        compatible: true,
        serverVersion: "N/A",
        clientVersion: client.apiVersion,
      });

      // Balances, account info & summary
      expect(await client.getBalance(depositor)).toBe("1000.0000000");
      const info = await client.getAccountInfo();
      expect(info.isActive).toBe(true);
      const summary = await client.getAccountSummary();
      expect(summary.balanceXlm).toBe("1000.0000000");
      expect(summary.trustlines).toEqual([]);

      // Multi-account flows
      const changes: string[] = [];
      const unsubscribe = client.onAccountChange((ev) => changes.push(ev.type));
      const acc1 = client.addAccount({ address: depositor, label: "Alice", apiKey: "k-alice" });
      const acc2 = client.addAccount({ address: beneficiary, label: "Bob" });
      expect(client.activeAccount?.id).toBe(acc1.id);
      expect(client.resolveAccount(acc2.id)?.id).toBe(acc2.id);
      expect(() => client.resolveAccount("missing-account")).toThrow();

      const scoped = await client.asAccount(acc2.id, async () => client.activeAccount?.id);
      expect(scoped).toBe(acc2.id);
      expect(client.activeAccount?.id).toBe(acc1.id);

      // asAccount restores null when no account was previously active
      client.accounts.deactivate();
      expect(client.activeAccount).toBeNull();
      await client.asAccount(acc2.id, async () => {
        expect(client.activeAccount?.id).toBe(acc2.id);
      });
      expect(client.activeAccount).toBeNull();

      client.useAccount(acc1.id);
      expect(client.activeAccount?.id).toBe(acc1.id);
      unsubscribe();
      expect(changes.length).toBeGreaterThan(0);

      // Sessions
      expect(client.getSession()).toBeNull();
      const session = client.setSession("tok-123");
      expect(session.token).toBe("tok-123");
      const customExpiry = client.setSession("tok-456", undefined, 9_999_999);
      expect(customExpiry.expiresAt).toBe(9_999_999);
      expect(client.getSession()?.token).toBe("tok-456");
      expect(client.clearSession()).toBe(true);
      expect(client.clearSession()).toBe(false);

      // Auth headers without account / apiKey
      const bareClient = createMockTrustFlowClient({
        contractId: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBABSC4",
        rpcUrl: "https://custom-rpc.example.com",
        horizonUrl: "https://custom-horizon.example.com",
        networkPassphrase: "Custom Passphrase",
        version: "9.9.9",
        apiVersion: "2.0",
        apiKey: undefined,
      });
      expect(bareClient.getAuthHeaders()).not.toHaveProperty("Authorization");
      expect(bareClient.getAuthHeaders()).not.toHaveProperty("X-TrustFlow-Account");
      expect(bareClient.rpcUrl).toBe("https://custom-rpc.example.com");
      expect(bareClient.horizonUrl).toBe("https://custom-horizon.example.com");
      expect(bareClient.networkPassphrase).toBe("Custom Passphrase");
      expect(bareClient.getConfig().activeAccount).toBeNull();

      // Auth headers & config & contract binding
      const headers = client.getAuthHeaders();
      expect(headers.Authorization).toBe("Bearer k-alice");
      expect(headers["X-TrustFlow-Account"]).toBe(acc1.id);

      const cfg = client.getConfig();
      expect(cfg.accountCount).toBe(2);
      expect(cfg.activeAccount).toBe(depositor);

      const binding = client.createContractBinding([]);
      expect(binding.methods).toEqual({});

      await client.disconnect();
      expect(client.isConnected()).toBe(false);
    });

    it("supports partial overrides including getters and Jest spies", async () => {
      const getBalance = jest.fn().mockResolvedValue("42.5000000");
      const client = createMockTrustFlowClient({
        network: "MAINNET",
        apiBaseUrl: "https://api.example.com",
        apiKey: "secret-key",
        getBalance,
      });

      expect(client.network).toBe("MAINNET");
      expect(await client.getBalance(depositor)).toBe("42.5000000");
      expect(getBalance).toHaveBeenCalledWith(depositor);
      expect(client.getConfig().apiConfigured).toBe(true);
      expect((await client.verifyApiCompatibility()).serverVersion).toBe(client.apiVersion);
      expect(client.getAuthHeaders().Authorization).toBe("Bearer secret-key");
    });
  });

  describe("createMockEscrowClient", () => {
    it("exercises all default methods and supports overrides", async () => {
      const client = createMockEscrowClient();

      const created = await client.createEscrow({
        depositor,
        beneficiary,
        amountXLM: "10",
      });
      expect(created.ok).toBe(true);
      if (created.ok) expect(created.data.escrowId).toBe("esc-mock-1");

      const funded = await client.fund("esc-1", depositor, 10_000_000n);
      expect(funded.ok).toBe(true);

      const claimed = await client.claim("esc-1", beneficiary);
      expect(claimed.ok).toBe(true);

      const released = await client.releaseEscrow("esc-1", depositor);
      expect(released.ok).toBe(true);

      const fee = await client.estimateReleaseFee("esc-1", depositor);
      expect(fee).toEqual({ ok: true, data: { estimatedFeeStroops: 10_100 } });

      const escrow = await client.getEscrow("esc-42");
      expect(escrow.ok).toBe(true);
      if (escrow.ok) expect(escrow.data?.id).toBe("esc-42");

      const gigs = await client.getGigs();
      expect(gigs.ok).toBe(true);
      if (gigs.ok) {
        expect(gigs.data.data).toHaveLength(1);
        expect(gigs.data.hasMore).toBe(false);
      }

      const customRelease = jest.fn().mockResolvedValue({ ok: false, error: "unauthorized" });
      const overridden = createMockEscrowClient({ releaseEscrow: customRelease });
      const failed = await overridden.releaseEscrow("esc-1", depositor);
      expect(failed).toEqual({ ok: false, error: "unauthorized" });
      expect(customRelease).toHaveBeenCalledWith("esc-1", depositor);
    });
  });

  describe("createMockJurorClient", () => {
    it("exercises commit-reveal, local salt storage, vote, submitReveal, and overrides", async () => {
      const client = createMockJurorClient();
      const salt = new Uint8Array(32).fill(7);

      const commitment = client.createVoteCommitment(true, salt);
      expect(commitment.salt).toEqual(salt);
      expect(client.getStoredSalt(commitment.commitmentHex)).toEqual(salt);
      expect(client.getStoredSalt(commitment.commitment)).toEqual(salt);

      const revealed = client.revealVote(true, salt);
      expect(revealed.commitmentHex).toBe(commitment.commitmentHex);

      expect(client.removeStoredSalt(commitment.commitment)).toBe(true);
      expect(client.getStoredSalt(commitment.commitmentHex)).toBeUndefined();

      client.createVoteCommitment(false, salt);
      client.clearStoredSalts();
      expect(client.getStoredSalt(commitment.commitmentHex)).toBeUndefined();

      const voteResult = await client.vote({
        disputeId: "dsp-1",
        jurorAddress: depositor,
        vote: { encrypted: false, choice: "approve" },
      });
      expect(voteResult.ok).toBe(true);
      if (voteResult.ok) {
        expect(voteResult.data.disputeId).toBe("dsp-1");
        expect(voteResult.data.encrypted).toBe(false);
      }

      const revealObj = await client.submitReveal({
        disputeId: "dsp-1",
        jurorAddress: depositor,
        voteForDepositor: true,
        salt,
      });
      expect(revealObj.ok).toBe(true);
      if (revealObj.ok) {
        expect(revealObj.data.voteForDepositor).toBe(true);
      }

      const revealPositional = await client.submitReveal("dsp-2", beneficiary, false, salt);
      expect(revealPositional.ok).toBe(true);
      if (revealPositional.ok) {
        expect(revealPositional.data.disputeId).toBe("dsp-2");
        expect(revealPositional.data.jurorAddress).toBe(beneficiary);
        expect(revealPositional.data.voteForDepositor).toBe(false);
      }

      // Positional fallback defaults when optional args omitted via untyped call
      const revealFallback = await (client.submitReveal as any)("dsp-3");
      expect(revealFallback.ok).toBe(true);
      if (revealFallback.ok) {
        expect(revealFallback.data.disputeId).toBe("dsp-3");
        expect(revealFallback.data.voteForDepositor).toBe(true);
      }

      const customVote = jest.fn().mockResolvedValue({ ok: false, error: "dispute closed" });
      const overridden = createMockJurorClient({ vote: customVote });
      const res = await overridden.vote({
        disputeId: "dsp-1",
        jurorAddress: depositor,
        vote: { encrypted: false, choice: "reject" },
      });
      expect(res).toEqual({ ok: false, error: "dispute closed" });
      expect(customVote).toHaveBeenCalledTimes(1);
    });
  });
});
