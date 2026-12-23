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

export class CanceledTurnError extends ActionError {}
export class RouteReviewError extends ActionError {}

export class ArchivedProjectWorkspaceError extends Error {}

export class ReactionRejectedError extends Error {}

export class PaseoUnavailableError extends Error {
  constructor(cause: unknown) {
    super('Paseo 宿主暂时不可用。', { cause });
  }
}
