// Thrown in place of a command's result once a signal has asked this process to stop.
export class HeldSignalError extends Error {
  readonly exitCode: number;

  constructor(exitCode: number) {
    super('stopped by a signal');

    this.name = 'HeldSignalError';
    this.exitCode = exitCode;
  }
}
