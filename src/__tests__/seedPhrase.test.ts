// test functions in seedPhrase.ts

import { describe, it, expect } from '@jest/globals';
import { mnemonicToAccount } from 'viem/accounts';
import { generateSeedPhrase, splitPastedPhrase, verifyAndSanitizeSeedPhrase } from '~/utils/seedPhrase';

describe('seedPhrase', () => {
  const validSeedPhrase = 'pear stone nephew summer west purpose load anger robust circle addict memory';
  const invalidWordSeedPhrase = validSeedPhrase.replace('pear', '1nv4l1d');
  const invalidLengthSeedPhrase = validSeedPhrase.split(' ').slice(0, 11).join(' ');

  it('should generate a valid seed phrase', () => {
    const seedPhrase = generateSeedPhrase();

    expect(seedPhrase).toBeDefined();
    expect(seedPhrase.split(' ').length).toBe(12);
    expect(mnemonicToAccount(seedPhrase)).toBeDefined();
  });

  it('should verify and sanitize a seed phrase', () => {
    const seedPhraseWithCommas = validSeedPhrase.replace(' ', ',');
    const sanitizedSeedPhrase = verifyAndSanitizeSeedPhrase(seedPhraseWithCommas);

    expect(sanitizedSeedPhrase).toBe(validSeedPhrase);
  });

  it('should accept words that a phone keyboard capitalized', () => {
    const capitalized = validSeedPhrase.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

    expect(verifyAndSanitizeSeedPhrase(capitalized)).toBe(validSeedPhrase);
    expect(verifyAndSanitizeSeedPhrase(validSeedPhrase.toUpperCase())).toBe(validSeedPhrase);
  });

  it('should split a pasted phrase on spaces, new lines, commas and numbering', () => {
    const words = validSeedPhrase.split(' ');

    expect(splitPastedPhrase(`  ${validSeedPhrase}\n`)).toEqual(words);
    expect(splitPastedPhrase(words.join('\r\n'))).toEqual(words);
    expect(splitPastedPhrase(words.join(', '))).toEqual(words);
    expect(splitPastedPhrase(words.map((word, i) => `${i + 1}. ${word}`).join('\n'))).toEqual(words);
    expect(splitPastedPhrase('')).toEqual([]);
  });

  it('should throw an error if the seed phrase is not 12 words', () => {
    const seedPhrase11Words = invalidLengthSeedPhrase;

    expect(() => verifyAndSanitizeSeedPhrase(seedPhrase11Words)).toThrow();
  });

  it('should throw an error if the seed phrase contains invalid words', () => {
    expect(() => verifyAndSanitizeSeedPhrase(invalidWordSeedPhrase)).toThrow();
  });
});
