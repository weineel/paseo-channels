export class ActionError extends Error {
  readonly publicMessage: string;
  constructor(message: string) {
    super(message);
    this.name = 'ActionError';
    this.publicMessage = message;
  }
}
