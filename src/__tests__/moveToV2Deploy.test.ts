/** @jest-environment node */
import { describe, expect, it } from '@jest/globals';
import { keccak256, slice, zeroHash } from 'viem';
import { CREATE2_FACTORY, migratorDeployment } from '~/moveToV2/migrator';
import { V1_MIGRATOR_BUILD, V1_MIGRATOR_CREATION_CODE } from '~/moveToV2/migratorCode';

describe('the one-transaction contract', () => {
  it('carries the reviewed code', () => {
    expect(keccak256(V1_MIGRATOR_CREATION_CODE)).toBe(V1_MIGRATOR_BUILD.codeHash);
    expect(V1_MIGRATOR_BUILD.codeHash).toBe('0xca23c3db4dbbd1c2cefe203d675ec1596adf273307f7ef3e10f4e6281777c83d');
  });

  it('goes through the factory with salt zero', () => {
    const tx = migratorDeployment(V1_MIGRATOR_CREATION_CODE);
    expect(tx.to).toBe(CREATE2_FACTORY);
    expect(tx.value).toBe(0n);
    expect(slice(tx.data, 0, 32)).toBe(zeroHash);
  });

  it('is refused at any other address', () => {
    expect(() => migratorDeployment(`${V1_MIGRATOR_CREATION_CODE}00`)).toThrow(/does not match/);
  });
});
