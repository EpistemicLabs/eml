# @engramprotocol/protocol

The EML team-brain protocol: the log format, keys, signatures and sealing that the cockpit's brain
server and the relay compute the same way. `PROTOCOL.md` describes everything that crosses the wire;
`vectors/` holds the test vectors any other implementation can check itself against.

## Two entries

- `@engramprotocol/protocol/log`: the log format alone (canonical JSON, the op envelope, the hash
  chain). No crypto library, nothing to wait for.
- `@engramprotocol/protocol`: everything, including keys, signatures, sealing, invites, logins and
  the relay frames. It uses libsodium (`libsodium-wrappers`, WebAssembly), which loads
  asynchronously.

## Await `ready()` once

```ts
import { ready, newDeviceKeys } from '@engramprotocol/protocol'

await ready()
const device = newDeviceKeys()
```

Await `ready()` once before the first call that needs libsodium. A call before it has resolved
throws `libsodium is not loaded: await ready() …`, a plain `Error`, never a `ProtocolError`: it is
a bug in the caller, not a bad input. Loading libsodium in some other way does not count; only this
package's `ready()` does.

In tests, await it at the top of the file, not in `beforeAll`: the test runner runs `describe`
bodies before any hook, so a key built there would come before libsodium.

## Errors

- `ProtocolError`: a protocol object that is malformed, forged or not allowed here. Callers reject
  the input.
- `UnsupportedVersionError` (a `ProtocolError`): an object of a newer protocol version than this one.
