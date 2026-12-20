import { createHash } from 'node:crypto';

// Hex SHA-256 of a string or bytes.
export const sha256 = value => createHash('sha256').update(value).digest('hex');
// Hex SHA-256 of a value's JSON text; equal values give equal hashes only if key order matches.
export const sha256Json = value => sha256(JSON.stringify(value));
