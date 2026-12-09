export class ActionError extends Error {
  readonly publicMessage: string;
  readonly turnId?: string;
  constructor(message: string, turnId?: string) {
    super(message);
    this.name = 'ActionError';
    this.publicMessage = message;
    this.turnId = turnId;
  }
}

export class RouteReviewError extends ActionError {}

export class ArchivedProjectWorkspaceError extends Error {}
