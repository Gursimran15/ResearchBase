import { computerName, isRemovalSignIn, removalSignIn } from './groups';

describe('what a computer is called among one’s own computers', () => {
  it('by its system, never “This computer”, which every other computer in the list would be called as well', () => {
    expect(computerName('This computer (Windows)')).toBe('A Windows computer');
    expect(computerName('This computer (macOS)')).toBe('A Mac');
    expect(computerName('This computer (Linux)')).toBe('A Linux computer');
  });

  it('a sign-in made only to remove a computer keeps saying so, also under a name sent before', () => {
    const removal = removalSignIn(computerName('This computer (Windows)'));
    expect(removal).toBe('A Windows computer (only to remove a computer)');
    expect(isRemovalSignIn(removal)).toBe(true);
    expect(computerName('This computer (Windows) (only to remove a computer)')).toBe(removal);
  });

  it('leaves every other name as it is', () => {
    for (const name of ['This computer', 'This computer (Plan 9)', 'test program', 'Laptop', '', 'Not This computer (Windows)']) expect(computerName(name)).toBe(name);
  });
});
