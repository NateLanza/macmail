/** How a step of the account check ends early. The words of both are for the report. */

export class StepError extends Error {}

/** Ends a step that cannot be tried. */
export class NotRunError extends Error {}
