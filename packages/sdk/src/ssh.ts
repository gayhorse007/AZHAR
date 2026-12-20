import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToBase64 } from "./util.js";

export interface SshKeypair {
  /** OpenSSH public key line, safe to send to vendors. */
  publicKey: string;
  /** OpenSSH private key (PEM). Keep it on this device; never transmit or log it. */
  privateKey: string;
}

function u32(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function sshString(data: Uint8Array | string): Uint8Array {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return concat(u32(bytes.length), bytes);
}

/** Generate an Ed25519 SSH keypair entirely on the client (browser or local process). */
export function generateSshKeypair(comment = "azhar-gpu"): SshKeypair {
  const secret = ed25519.utils.randomSecretKey();
  const pub = ed25519.getPublicKey(secret);
  const keyType = "ssh-ed25519";
  const pubBlob = concat(sshString(keyType), sshString(pub));
  const publicKey = `${keyType} ${bytesToBase64(pubBlob)} ${comment}`;

  // openssh-key-v1, unencrypted
  const check = crypto.getRandomValues(new Uint8Array(4));
  let priv = concat(
    check,
    check,
    sshString(keyType),
    sshString(pub),
    sshString(concat(secret, pub)),
    sshString(comment),
  );
  const padLen = (8 - (priv.length % 8)) % 8;
  priv = concat(priv, Uint8Array.from({ length: padLen }, (_, i) => i + 1));

  const blob = concat(
    new TextEncoder().encode("openssh-key-v1\0"),
    sshString("none"),
    sshString("none"),
    sshString(new Uint8Array(0)),
    u32(1),
    sshString(pubBlob),
    sshString(priv),
  );
  const b64 = bytesToBase64(blob).replace(/(.{70})/g, "$1\n").trimEnd();
  const privateKey = `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}\n-----END OPENSSH PRIVATE KEY-----\n`;
  return { publicKey, privateKey };
}
