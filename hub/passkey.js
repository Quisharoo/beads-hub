import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify
} from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

/**
 * Passkey (WebAuthn) owner sign-in for owner-key hubs (decision 0007). Only
 * the subset the hub needs: ES256 and Ed25519 keys, no attestation, one rpId
 * (the hub host) and one exact origin. Credentials live in operator state
 * (`passkeys.json`, mode 0600), never in the repository.
 */

const CHALLENGE_MS = 120000;
const MAX_CHALLENGES = 256;
const MAX_PASSKEYS = 16;
const UP = 0x01;
const AT = 0x40;
const ED = 0x80;

/**
 * Decodes one CBOR item: unsigned and negative integers, byte and text
 * strings, arrays, maps and the simple values false, true and null. Tags,
 * floats and indefinite lengths are refused; WebAuthn does not need them.
 *
 * @param {Buffer} bytes
 * @param {number} [start]
 * @returns {{value: unknown, end: number}}
 */
export function decodeCbor(bytes, start = 0) {
  let at = start;
  /** @param {number} info */
  function length(info) {
    if (info < 24) return info;
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : 0;
    if (!size || at + size > bytes.length)
      throw new Error('Unsupported CBOR length');
    const value = bytes.readUIntBE(at, size);
    at += size;
    return value;
  }
  /**
   * @param {number} depth
   * @returns {unknown}
   */
  function item(depth) {
    if (depth > 8 || at >= bytes.length) throw new Error('Malformed CBOR');
    const head = bytes[at++];
    const major = head >> 5;
    const info = head & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      throw new Error('Unsupported CBOR value');
    }
    const n = length(info);
    if (major === 0) return n;
    if (major === 1) return -1 - n;
    if (major === 2 || major === 3) {
      if (at + n > bytes.length) throw new Error('Malformed CBOR');
      const value = bytes.subarray(at, at + n);
      at += n;
      return major === 2 ? Buffer.from(value) : value.toString('utf8');
    }
    if (n > 64) throw new Error('CBOR collection too large');
    if (major === 4) return Array.from({ length: n }, () => item(depth + 1));
    if (major === 5) {
      const map = new Map();
      for (let i = 0; i < n; i++) {
        const key = item(depth + 1);
        if (map.has(key)) throw new Error('Duplicate CBOR key');
        map.set(key, item(depth + 1));
      }
      return map;
    }
    throw new Error('Unsupported CBOR type');
  }
  const value = item(0);
  return { value, end: at };
}

/** @param {Buffer} bytes */
const b64 = (bytes) => bytes.toString('base64url');

/**
 * A COSE public key as SPKI DER. ES256 (P-256) and EdDSA (Ed25519) only.
 *
 * @param {unknown} cose
 * @returns {{alg: -7|-8, spki: Buffer}}
 */
export function coseKey(cose) {
  if (!(cose instanceof Map)) throw new Error('Invalid credential key');
  const x = cose.get(-2);
  const coordinate = (/** @type {unknown} */ v) =>
    Buffer.isBuffer(v) && v.length === 32;
  /** @type {import('node:crypto').JsonWebKey} */
  let jwk;
  /** @type {-7|-8} */
  let alg;
  if (
    cose.get(3) === -7 &&
    cose.get(1) === 2 &&
    cose.get(-1) === 1 &&
    coordinate(x) &&
    coordinate(cose.get(-3))
  ) {
    alg = -7;
    jwk = { kty: 'EC', crv: 'P-256', x: b64(x), y: b64(cose.get(-3)) };
  } else if (
    cose.get(3) === -8 &&
    cose.get(1) === 1 &&
    cose.get(-1) === 6 &&
    coordinate(x)
  ) {
    alg = -8;
    jwk = { kty: 'OKP', crv: 'Ed25519', x: b64(x) };
  } else throw new Error('Unsupported credential key. Use ES256 or Ed25519.');
  // Throws for a point that is not on the curve.
  const spki = createPublicKey({ key: jwk, format: 'jwk' }).export({
    type: 'spki',
    format: 'der'
  });
  return { alg, spki };
}

/**
 * @param {Buffer} data
 * @param {boolean} attested
 */
export function parseAuthData(data, attested) {
  if (data.length < 37) throw new Error('Authenticator data too short');
  const flags = data[32];
  const result = {
    rpIdHash: data.subarray(0, 32),
    flags,
    signCount: data.readUInt32BE(33),
    /** @type {Buffer|undefined} */ credentialId: undefined,
    /** @type {unknown} */ cose: undefined
  };
  if (!attested) return result;
  if (!(flags & AT) || data.length < 55)
    throw new Error('No attested credential');
  const size = data.readUInt16BE(53);
  if (55 + size > data.length) throw new Error('Malformed credential');
  result.credentialId = Buffer.from(data.subarray(55, 55 + size));
  let { value, end } = decodeCbor(data, 55 + size);
  result.cose = value;
  if (flags & ED) end = decodeCbor(data, end).end;
  if (end !== data.length) throw new Error('Trailing authenticator data');
  return result;
}

const credential = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{16,1366}$/),
  alg: z.union([z.literal(-7), z.literal(-8)]),
  public_key: z.string().regex(/^[A-Za-z0-9_-]+$/),
  sign_count: z.number().int().min(0).max(0xffffffff),
  created: z.string()
});
const storeFile = z.object({ credentials: z.array(credential) });
/** @typedef {z.infer<typeof credential>} Credential */

const field = z
  .string()
  .regex(/^[A-Za-z0-9_-]*$/)
  .max(16384);
const assertion = z.object({
  id: field,
  clientDataJSON: field,
  authenticatorData: field,
  signature: field,
  next: z.string().max(64).optional()
});
const attestation = z.object({
  id: field,
  clientDataJSON: field,
  attestationObject: field
});

/**
 * @param {string} directory - Operator config directory.
 * @param {string} host - The hub DNS name, which is the WebAuthn rpId.
 * @param {string} origin - The exact approval origin, with port.
 * @param {()=>number} now
 */
export function passkeys(directory, host, origin, now) {
  const file = join(directory, 'passkeys.json');
  const rpIdHash = createHash('sha256').update(host).digest();
  /** @type {Map<string,{purpose:'get'|'create',expires:number}>} */
  const challenges = new Map();
  let queue = Promise.resolve();
  /**
   * Serializes read-modify-write so a counter update never loses a new key.
   *
   * @template T
   * @param {()=>Promise<T>} work
   * @returns {Promise<T>}
   */
  function locked(work) {
    const run = queue.then(work, work);
    queue = run.then(
      () => {},
      () => {}
    );
    return run;
  }
  /** @returns {Promise<Credential[]>} */
  async function list() {
    const text = await readFile(file, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return text === undefined
      ? []
      : storeFile.parse(JSON.parse(text)).credentials;
  }
  /** @param {Credential[]} credentials */
  async function save(credentials) {
    await writeFile(
      file + '.tmp',
      JSON.stringify({ credentials }, null, 2) + '\n',
      { mode: 0o600 }
    );
    await rename(file + '.tmp', file);
  }
  /** @param {'get'|'create'} purpose */
  function challenge(purpose) {
    for (const [key, entry] of challenges)
      if (entry.expires <= now()) challenges.delete(key);
    while (challenges.size >= MAX_CHALLENGES)
      challenges.delete(challenges.keys().next().value ?? '');
    const value = b64(randomBytes(32));
    challenges.set(value, { purpose, expires: now() + CHALLENGE_MS });
    return value;
  }
  /**
   * Checks clientDataJSON and burns its challenge, which is single use even
   * when the rest of the ceremony fails.
   *
   * @param {Buffer} bytes
   * @param {'get'|'create'} purpose
   */
  function clientData(bytes, purpose) {
    /** @type {{type?:unknown,challenge?:unknown,origin?:unknown,crossOrigin?:unknown}} */
    const data = JSON.parse(bytes.toString('utf8'));
    const given = typeof data.challenge === 'string' ? data.challenge : '';
    const entry = challenges.get(given);
    challenges.delete(given);
    if (!entry || entry.purpose !== purpose || entry.expires <= now())
      throw new Error('Challenge expired or already used. Try again.');
    if (data.type !== 'webauthn.' + purpose)
      throw new Error('Wrong ceremony type');
    if (data.origin !== origin || data.crossOrigin === true)
      throw new Error('Wrong origin');
  }
  /** @param {Buffer} hash */
  function rightRp(hash) {
    return hash.length === 32 && timingSafeEqual(hash, rpIdHash);
  }
  return {
    list,
    /** Options for navigator.credentials.get. Discoverable credentials only. */
    loginOptions() {
      return { challenge: challenge('get'), rpId: host, timeout: CHALLENGE_MS };
    },
    async registerOptions() {
      return {
        challenge: challenge('create'),
        rp: { id: host, name: 'Beads Hub' },
        user: { id: b64(Buffer.from('beads-hub-owner')), name: 'owner' },
        exclude: (await list()).map((c) => c.id),
        timeout: CHALLENGE_MS
      };
    },
    /**
     * Verifies a sign-in assertion. Resolves to the requested `next` path on
     * success and throws with a reason otherwise.
     *
     * @param {unknown} body
     */
    async login(body) {
      const given = assertion.parse(body);
      const client = Buffer.from(given.clientDataJSON, 'base64url');
      clientData(client, 'get');
      const authData = Buffer.from(given.authenticatorData, 'base64url');
      const parsed = parseAuthData(authData, false);
      if (!rightRp(parsed.rpIdHash)) throw new Error('Wrong relying party');
      if (!(parsed.flags & UP)) throw new Error('User presence required');
      return locked(async () => {
        const all = await list();
        const found = all.find((c) => c.id === given.id);
        if (!found) throw new Error('Unknown passkey');
        const signed = Buffer.concat([
          authData,
          createHash('sha256').update(client).digest()
        ]);
        const key = createPublicKey({
          key: Buffer.from(found.public_key, 'base64url'),
          format: 'der',
          type: 'spki'
        });
        const signature = Buffer.from(given.signature, 'base64url');
        let valid;
        try {
          valid =
            found.alg === -7
              ? verify('sha256', signed, { key, dsaEncoding: 'der' }, signature)
              : verify(null, signed, key, signature);
        } catch {
          valid = false;
        }
        if (!valid) throw new Error('Invalid passkey signature');
        if (
          (parsed.signCount || found.sign_count) &&
          parsed.signCount <= found.sign_count
        )
          throw new Error('Passkey counter did not increase. Possible clone.');
        if (parsed.signCount !== found.sign_count) {
          found.sign_count = parsed.signCount;
          await save(all);
        }
        return given.next;
      });
    },
    /**
     * Registers a new passkey. The caller must have checked that the owner
     * signed in with the owner key.
     *
     * @param {unknown} body
     */
    async register(body) {
      const given = attestation.parse(body);
      clientData(Buffer.from(given.clientDataJSON, 'base64url'), 'create');
      const object = decodeCbor(
        Buffer.from(given.attestationObject, 'base64url')
      ).value;
      const authData = object instanceof Map ? object.get('authData') : null;
      if (!Buffer.isBuffer(authData)) throw new Error('Malformed attestation');
      const parsed = parseAuthData(authData, true);
      if (!rightRp(parsed.rpIdHash)) throw new Error('Wrong relying party');
      if (!(parsed.flags & UP)) throw new Error('User presence required');
      const id = b64(/** @type {Buffer} */ (parsed.credentialId));
      if (id !== given.id) throw new Error('Credential id mismatch');
      const { alg, spki } = coseKey(parsed.cose);
      return locked(async () => {
        const all = await list();
        if (all.some((c) => c.id === id))
          throw new Error('Passkey already registered');
        if (all.length >= MAX_PASSKEYS)
          throw new Error('Too many passkeys. Remove one first.');
        all.push({
          id,
          alg,
          public_key: b64(spki),
          sign_count: parsed.signCount,
          created: new Date(now()).toISOString()
        });
        await save(all);
      });
    },
    /** @param {string} id */
    remove(id) {
      return locked(async () => {
        const all = await list();
        const rest = all.filter((c) => c.id !== id);
        if (rest.length === all.length) return false;
        await save(rest);
        return true;
      });
    }
  };
}

/**
 * Browser side of both ceremonies. Served inline and allowed by its CSP
 * hash; it posts JSON to the same origin, which sends the Origin header the
 * hub checks.
 */
export const passkeyScript = `const b64=(b)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
const bytes=(s)=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),(c)=>c.charCodeAt(0));
const button=document.getElementById('passkey');
const statusLine=document.getElementById('passkey-status');
async function post(path,body){const reply=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!reply.ok)throw new Error(await reply.text());return reply.json();}
async function signIn(){const o=await post('/admin/login/challenge',{});const c=await navigator.credentials.get({publicKey:{challenge:bytes(o.challenge),rpId:o.rpId,timeout:o.timeout,userVerification:'preferred',allowCredentials:[]}});const r=await post('/admin/login/passkey',{id:c.id,clientDataJSON:b64(c.response.clientDataJSON),authenticatorData:b64(c.response.authenticatorData),signature:b64(c.response.signature),next:button.dataset.next});location.assign(r.next);}
async function register(){const o=await post('/admin/passkey/challenge',{});const c=await navigator.credentials.create({publicKey:{challenge:bytes(o.challenge),rp:o.rp,user:{id:bytes(o.user.id),name:o.user.name,displayName:o.user.name},pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-8}],authenticatorSelection:{residentKey:'required',requireResidentKey:true,userVerification:'preferred'},attestation:'none',excludeCredentials:o.exclude.map((id)=>({type:'public-key',id:bytes(id)})),timeout:o.timeout}});await post('/admin/passkey/register',{id:c.id,clientDataJSON:b64(c.response.clientDataJSON),attestationObject:b64(c.response.attestationObject)});location.reload();}
if(button&&window.PublicKeyCredential){button.hidden=false;button.addEventListener('click',async()=>{statusLine.textContent='';try{await(button.dataset.action==='register'?register():signIn());}catch(error){statusLine.textContent=error instanceof Error?error.message:String(error);}});}`;
export const passkeyScriptHash = createHash('sha256')
  .update(passkeyScript)
  .digest('base64');
