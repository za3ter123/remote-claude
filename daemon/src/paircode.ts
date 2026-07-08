/**
 * Pair code generation + console banner.
 * Unambiguous alphabet: no 0/O, 1/I/L to avoid user typos.
 */

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function generatePairCode(length = 6): string {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < length; i++) {
    out += ALPHABET[bytes[i] % ALPHABET.length]
  }
  return out
}

/** Print the pair code large and unmissable to the console. */
export function printPairCode(code: string): void {
  const spaced = code.split('').join('  ')
  const width = spaced.length + 8
  const line = '='.repeat(width)
  console.log('')
  console.log(line)
  console.log('    ' + spaced)
  console.log(line)
  console.log('  Pair code — type this into your client to connect.')
  console.log('')
}
