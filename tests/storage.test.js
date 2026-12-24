import { describe, it, expect } from 'vitest';
import { errorText } from '../src/io/storage.js';

describe('storage: error messages', () => {
  it('reads the message of plain errors and of rejected objects', () => {
    expect(errorText({ error: { message: 'Quota' } })).toBe('Quota');
    expect(errorText(new Error('Disk full'))).toBe('Disk full');
    expect(errorText('Failed')).toBe('Failed');
    expect(errorText(null)).toBe('');
  });
});
