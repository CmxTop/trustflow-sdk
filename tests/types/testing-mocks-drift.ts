/**
 * Compile-time drift guard for `@trustflow/sdk/testing` client mocks (#796).
 *
 * Included by `tsconfig.test.json` (`npm run typecheck:tests`). If a public
 * property or method is added, removed, or changes signature on
 * `TrustFlowClient`, `TrustFlowEscrowClient`, or `JurorClient`, one of the
 * bidirectional type assertions below will fail to compile.
 */
import type { TrustFlowClient } from '../../src/client';
import type { TrustFlowEscrowClient } from '../../src/escrow/client';
import type { JurorClient } from '../../src/juror/client';
import {
  createMockEscrowClient,
  createMockJurorClient,
  createMockTrustFlowClient,
  type MockEscrowClient,
  type MockJurorClient,
  type MockTrustFlowClient,
  type PublicInterface,
} from '../../src/testing/index';

type AssertAssignable<To, From extends To> = [To, From];

// 1. Bidirectional equality between each real class's PublicInterface and its Mock* alias.
export type TrustFlowClientMockMatchesReal = AssertAssignable<
  PublicInterface<TrustFlowClient>,
  MockTrustFlowClient
>;
export type RealTrustFlowClientMatchesMock = AssertAssignable<
  MockTrustFlowClient,
  TrustFlowClient
>;

export type EscrowClientMockMatchesReal = AssertAssignable<
  PublicInterface<TrustFlowEscrowClient>,
  MockEscrowClient
>;
export type RealEscrowClientMatchesMock = AssertAssignable<
  MockEscrowClient,
  TrustFlowEscrowClient
>;

export type JurorClientMockMatchesReal = AssertAssignable<
  PublicInterface<JurorClient>,
  MockJurorClient
>;
export type RealJurorClientMatchesMock = AssertAssignable<MockJurorClient, JurorClient>;

// 2. Factory return values satisfy the real public surfaces.
export const verifyFactoryReturnTypes = () => {
  const trustFlow = createMockTrustFlowClient() satisfies PublicInterface<TrustFlowClient>;
  const escrow = createMockEscrowClient() satisfies PublicInterface<TrustFlowEscrowClient>;
  const juror = createMockJurorClient() satisfies PublicInterface<JurorClient>;

  // Ensure exact key sets match (no extra or missing keys).
  type MissingOnTrustFlow = Exclude<keyof TrustFlowClient, keyof typeof trustFlow>;
  type ExtraOnTrustFlow = Exclude<keyof typeof trustFlow, keyof TrustFlowClient>;
  type MissingOnEscrow = Exclude<keyof TrustFlowEscrowClient, keyof typeof escrow>;
  type ExtraOnEscrow = Exclude<keyof typeof escrow, keyof TrustFlowEscrowClient>;
  type MissingOnJuror = Exclude<keyof JurorClient, keyof typeof juror>;
  type ExtraOnJuror = Exclude<keyof typeof juror, keyof JurorClient>;

  const _exactKeys: [
    MissingOnTrustFlow,
    ExtraOnTrustFlow,
    MissingOnEscrow,
    ExtraOnEscrow,
    MissingOnJuror,
    ExtraOnJuror,
  ] = null as unknown as [never, never, never, never, never, never];

  return { trustFlow, escrow, juror, _exactKeys };
};
