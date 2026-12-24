# @speicherstadt/secrets

Symmetric encryption for what an app stores: text in database columns and bytes in files or buckets. AES-256-GCM, bound to a purpose, with a key id in every value so keys can be rotated. Node's `crypto` only, zero dependencies.

The package is written in English, as are its names: several apps share it and some of them are written in English. In the plan it was called `geheim`.

## Keys

A key is 32 random bytes, configured as base64 (`openssl rand -base64 32`). Its id is the first 8 hex digits of its SHA-256 and is stored with every value.

```ts
import { parseKey } from "@speicherstadt/secrets/key";

const parsed = parseKey(process.env.MY_KEY ?? "");
if (!parsed.ok) throw new Error("MY_KEY: expected 32 bytes as base64");
const key = parsed.key;
```

`parseKey` accepts exactly 32 bytes as standard base64 or base64url, with or without padding, and nothing else: no surrounding whitespace, no mix of the two alphabets, no other spelling of the same bytes. Node's decoder would silently skip foreign characters and ignore the spare bits of the last one.

`keyFromBytes` takes the 32 bytes themselves, as a `Uint8Array`. A key object put together any other way is refused where it is used, unless it holds 32 bytes and an id of 8 hex digits: HKDF would derive keys from bytes of any length, even from none.

Functions that decrypt take a key ring: `keys[0]` is the current key, the others are old keys still in use. A [key file](#key-file) holds the ring as its lines.

Rotation is then:

1. Put the new key first.
2. Open every value with the new key alone: `decryptText([newKey], …)`, `decryptBytes([newKey], …)`. What does not open is opened with the whole ring, encrypted with the new key, stored, and opened once more with the new key alone.
3. Drop the old key once every value has passed. If one has not, keep it.

The key id does not tell whether a value is done: two keys can share an id, and a value skipped for its id is lost with the old key. `keyIdOfText` and `keyIdOfBytes` read it from a stored value (`undefined` for anything without the format's header), for a count of what each key still holds or for a log, not for that decision. The package has no helper for the loop; where the values live is the app's business.

## Text

```ts
import { purposeOf } from "@speicherstadt/secrets/purpose";
import { decryptText, encryptText } from "@speicherstadt/secrets/text";

const purpose = purposeOf("accounts", "token", 42); // '["accounts","token",42]'
const stored = encryptText(key, purpose, token); // "v1.630dcd29.r2bi…"
const opened = decryptText([key, oldKey], purpose, stored);
if (!opened.ok) throw new Error(`token: ${opened.reason}`);
```

The purpose names the place of the value, for example table, column and row. It is authenticated together with the key id: a value copied to another row, or one whose key id was rewritten, does not decrypt.

`purposeOf` is the recommended way to write it: the parts, each a non-empty text or a safe integer, as a JSON array. One fixed purpose for every row does not bind a value to its row, and parts joined with a separator are ambiguous (`a:b` + `c` is `a` + `b:c`). Any other well-formed text still works as a purpose, so values written earlier keep theirs.

An empty purpose is refused when encrypting, and so is one with an unpaired surrogate (as UTF-8 it would be the bytes of another purpose); the same holds for bytes and subkeys.

`encryptText` also refuses a plain text with an unpaired surrogate, as `"🔑".slice(0, 1)` leaves one: as UTF-8 it would be stored as U+FFFD and come back as another text.

Decrypting returns a result, it does not throw:

| `reason` | Meaning |
|---|---|
| `not_a_secret` | Not in this format, for example plaintext left in the column |
| `unknown_key` | Written with a key that is not in the ring |
| `invalid` | Changed, moved to another purpose, or the key with this id is a different one |

Format: `v1.<key id>.<base64url(nonce ‖ tag ‖ ciphertext)>`, key id as 8 lowercase hex digits, base64url without padding, nonce 12 bytes, tag 16 bytes, additional data `<purpose>\n<key id>`; purpose and plaintext in UTF-8. It is the format of Speicherstadt/steuerzentrale, bit for bit; a test decrypts a value written there.

Text values, and with them [check values](#check-value-at-start), are encrypted with the key itself under a random 96-bit nonce: one key must not encrypt more than 2^32 of them in all (NIST SP 800-38D, section 8.3).

## Bytes

```ts
import { BYTES_OVERHEAD, decryptBytes, encryptBytes } from "@speicherstadt/secrets/bytes";

const sealed = encryptBytes(key, objectName, pdf); // pdf.length + BYTES_OVERHEAD bytes
const opened = decryptBytes([key], objectName, sealed);
if (opened.ok) use(opened.bytes);
```

Every value is encrypted with its own key, derived from the master key and a random salt with HKDF-SHA256 (RFC 5869; info `speicherstadt/secrets/v1/bytes`, 32 bytes). The limit of 2^32 encryptions per key that NIST SP 800-38D (section 8.3) sets for random nonces therefore does not apply to the master key, however many files there are.

Format, lengths in bytes: `"SPSC"` (4) | version `0x01` (1) | key id (4, the 8 hex digits as bytes) | salt (32) | nonce (12) | tag (16) | ciphertext. Additional data: the first 41 bytes followed by the purpose in UTF-8. The results are the same three reasons as for text.

A value is encrypted and decrypted in one piece, in memory; there is no streaming. `encryptBytes` takes a `Uint8Array` (a `Buffer` is one) and refuses anything else: of a string the cipher would encrypt the UTF-8, with U+FFFD for an unpaired surrogate.

## Subkeys

```ts
import { deriveKey } from "@speicherstadt/secrets/derive";

const nameKey = deriveKey(key, "object-names"); // 32 bytes, e.g. for HMAC-SHA256 over object names
```

A third argument sets the length, 16 to 64 bytes: `deriveKey(key, "cache", 16)`. The same key, purpose and length always give the same subkey. The purpose may take up to 990 bytes as UTF-8, a longer one throws a `RangeError`: Node's HKDF takes 1024 bytes of `info`. Another length gives an unrelated subkey, not the start of the longer one. A subkey changes when the master key is rotated: what was named or signed with it has to be redone. A large store, such as a bucket, therefore gets a random key of its own, kept encrypted with `encryptText`, and derives from that one: rotating the master key then re-encrypts this one value only. Rotating the master key does not replace the store's key: once the master key and the stored value are both known, so is the store's key, and the store has to be encrypted again under a new one.

HKDF-SHA256 (RFC 5869) with an empty salt. `info` is three parts without separators:

| Bytes | Content |
|---|---|
| 32 | `speicherstadt/secrets/v1/subkey` and a line feed (`0x0a`) |
| 2 | Length of the subkey in bytes, big-endian: `0x00 0x20` for 32 |
| rest | Purpose in UTF-8 |

HKDF itself leaves the length out of the calculation, so it is bound here, as TLS 1.3 does (RFC 8446, section 7.1). For the key `0x00` to `0x1f` and the purpose `object-names`, the 32 bytes are `e503b46842f07a4386ea262cba7bbbf6a877d6290b8472a44e72b914b77932f7`.

## Check value at start

```ts
import { createCheckValue, verifyCheckValue } from "@speicherstadt/secrets/check-value";

const stored = await readCheckValue(); // wherever the app keeps it, next to the data
if (stored === undefined) await writeCheckValue(createCheckValue(key, "my-store"));
else {
  const check = verifyCheckValue([key, oldKey], "my-store", stored);
  if (!check.ok) throw new Error(`wrong key for this store (${check.reason}, written with ${check.keyId})`);
  if (!check.current) await writeCheckValue(createCheckValue(key, "my-store"));
}
```

The check value is a text value (format above) of a fixed content. A wrong key then stops the start before anything is written with it, even while the store holds no secret yet. It shows that a key of the ring fits, not that the first one is meant to be there: a new key put first by mistake reads like a rotation (`current: false`) as long as the old key is in the ring.

## Key file

```ts
import { loadKeyFile } from "@speicherstadt/secrets/key-file";

const keys = await loadKeyFile("/data/secret.key"); // keys[0] is the current key
```

For apps that run without configuration. The file holds one key per line, as `parseKey` reads it ([Keys](#keys)), and nothing else; blanks around a key, Windows line ends and a byte order mark do not count. The first line is the current key, the lines below are old keys that still decrypt. Empty lines are skipped; a line that is not a key, a key that stands twice, and a file without any key are an error for the whole file. So is a path that names no regular file, such as a FIFO or a device: nothing is read from it. So is a file larger than 64 KiB, which is room for over a thousand keys of 45 bytes a line.

A missing file is created, with its folders, holding one random key, with mode `0600`; an existing file is never overwritten. Before the start goes on, the file and every folder from its own up to the top are made durable with `fsync`, so that a crash right after the first start does not lose the key. Every start does so, not only the one that created the file: a start before may have failed at its `fsync` or stopped short of it, and another one may still be creating the file. If an `fsync` fails, the start fails. Left out are a folder the app may not read, whatever lies on a file system without `fsync`, and on Windows every folder and a file that was already there (Windows flushes a file only through a handle that may write to it). On macOS, `fsync` under Bun does not make the drive write its own cache (Node does, with `F_FULLFSYNC`), so there a power cut can still lose a new key.

To rotate, the operator puts a new key (`openssl rand -base64 32`) on a line above the others and restarts the app; once every value opens with the new key alone ([Keys](#keys)), the old line is deleted.

The file must belong to the user the app runs as, or to root: its owner can replace the key, whatever the mode says. A file of anyone else is refused, also when the app runs as root and also on a read-only file system; the operator checks the key and gives the file to the user of the app (`chown`). A file of root is of use only to an app that runs as root, or mounted read-only: any other app without `CAP_FOWNER` reads it only through the rights of its group or of others and cannot take those away (`chmod`), so the start fails unless the file is mounted read-only. A container that runs as root therefore refuses a file mounted from the host that belongs to a host user, until it belongs to the user who is root inside the container. Where the container maps users (a user namespace, as rootless Podman uses one), that is not root of the host: `chown root` on the host gives the file to a user the container does not know.

A user namespace shows every user it does not map as one uid (65534 unless the host has set another). To an app with another uid their files are files of another user; an app that appears as that uid itself cannot tell them from its own. On Linux, `loadKeyFile` therefore asks the system about every file that shows the uid of the app, also when the app runs as root: it opens the open file once more through `/proc/self/fd` with `O_NOATIME`, which Linux grants to the owner, and to a process with `CAP_FOWNER` only for the file of a user its namespace maps. A uid may be that of unmapped users if it is 65534, what `/proc/sys/kernel/overflowuid` names, or any uid if that file is there but cannot be read or names none.

- The system denies it: the file is refused.
- The app has no file left to open or no memory to spare (`EMFILE`, `ENFILE`, `ENOMEM`), for the question or for reading `overflowuid`: the start fails and says so.
- No answer otherwise, as without `/proc`: the file is refused only if its uid may be that of unmapped users.
- A file that shows uid 0, for an app that is not root: the app does not ask (without `CAP_FOWNER` the system says no either way) and refuses the file where uid 0 may be that of unmapped users, a secret mounted read-only as well; there the key has to come from the environment.

The answer does not protect an app with `CAP_FOWNER` whose own user is not mapped: the file of a user who is mapped to that uid passes as its own.

A file its group or others may write to is refused too, on a read-only file system as well, because whoever could write to it may have replaced the key, which closing the file would hide: the operator checks the key and closes the file (`chmod 600`). Any other right of its group or others is taken away (mode `0600`); if that fails, or if the right is still there afterwards, the start fails. Only on a read-only file system, such as a mounted secret, the file stays as it is: who may read it there is up to the operator. Someone who already has the file open keeps writing to it after `chmod 600`, or keeps reading it after it was closed: only a file created anew is out of their reach, and after others could read it, it needs a new key too, with every value re-encrypted.

The rules are strict on purpose: loosening them later breaks no installation, tightening them later would, and the group of a file is not by itself a set of trusted processes. They refuse the key file in three places:

- A writable Kubernetes volume whose permissions the kubelet changes for `fsGroup` (not a secret, which it mounts read-only, and not a volume whose CSI driver changes them itself). The kubelet makes the files on it writable for the group: with `fsGroupChangePolicy: Always`, the default, at every start of the pod, so a key file the app created there is refused from the next start on. With `OnRootMismatch` it does so only while the root folder of the volume has another group than `fsGroup`, lacks one of the rights `0770` (read, write and search for owner and group) or lacks the setgid bit: at the first mount of a new volume, before the app has created the key file, and again once the root folder stops fitting, as after a change of `fsGroup`; then the key file is refused there as well. Either way the app has run with that file by then: the values it wrote need the key in it, so that key goes into the secret (below), and the file is not to be deleted before.
- A file system that keeps no Unix permissions: NTFS through ntfs-3g without `permissions` or a user mapping file, exFAT, CIFS without Unix extensions, folders Docker Desktop shares from Windows (the kernel's `ntfs3` keeps them, unless it is mounted with `noacsrules`, which older kernels offer). Every file has the mode the mount gives it, whatever `chmod` is told; unless that mode leaves the file to its owner alone (`umask=077`) and that owner is the user of the app (next point), the first start creates the key file and refuses it, and so does every start after it.
- A file system that sets the owner of a file itself: ntfs-3g and exFAT as above, which give every file to the user `uid=` names (by default the one who mounted them), or NFS that maps users on the server: with `root_squash`, the default, for an app that runs as root, and with `all_squash` for every app, unless `anonuid` is the app's user. Unless that is the user of the app, the key file the first start creates belongs to another user there, so it is refused, by that start and by every start after it; on ntfs-3g `chown` reports success and changes nothing.

In the last two the first start already fails, so no value was encrypted with the key of a file that start created. A file that was read before and is refused only now, as after a change of the mount, holds the key of what the app wrote: keep it. Nothing is deleted in any of the three: the file stays.

There the key comes from a secret instead. Either as a file mounted read-only, also one that belongs to root and that the app reads through its group, as Kubernetes mounts a secret. Or from the environment: the app reads a variable, in Kubernetes filled through `secretKeyRef`, with `parseKey` ([Keys](#keys)) and calls `loadKeyFile` only when the variable is not set; `parseKey` reads one key, so a ring takes one variable for each key, the new key in the first and the old one in a second until every value opens with the new key alone. If the rules do not fit your environment, [open an issue](https://github.com/Speicherstadt/bausteine/issues).

Folders the package creates get mode `0700`; a folder that is already there keeps its permissions. Keeping others from writing to the folder and to the folders above it, through another mount of the volume too, is up to the operator: whoever may write to one of them can delete the key file or put a link in its place. A link is followed, so a file of the app or of root whose content that user knows is read as the key file; the rule about the owner refuses only a file of that user's own. The folder of the key file should therefore belong to the user of the app alone, as it does when the package creates it. On Windows, `loadKeyFile` checks neither owner nor mode. Restrict access to the key file and keep others from writing to the folders above it using Windows ACLs. On macOS it checks owner and mode, but not access control lists, which can give rights the mode does not show and which a folder passes on to the files and folders created in it, the key file included: keep entries that allow others anything off the key file and the folders above it (`ls -le` shows them, `chmod -a#` removes one by its number).

## What it does not do

- No asymmetric encryption, no passwords (use a password hash), no key agreement.
- It does not read formats other than its own. An app that has stored secrets in another format decrypts them with its old code once and writes them back with this package.
- It does not hide the length of a value.
- The key lives in the process's memory; whoever reads that memory or the configuration has it.
