import type { AccountGate } from '../../src/account-gate.js'

/** An account gate that never locks, for host tests about other routes. */
export const openAccountGate: AccountGate = { locked: () => false, required: () => false, check: async () => false, signedIn: () => {}, signedOut: () => {} }
