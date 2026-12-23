import { LINE_ADD_CHOICE_MAX } from '@portfolio/luna-shopper/contracts';
import { ERROR_CODES } from './error-codes';
import { PROBLEM_JSON_CONTENT_TYPE } from './problem-details';

/**
 * The {@link ProblemDetails} envelope as a JSON Schema, for the published OpenAPI
 * document (plan 0019, section 3).
 *
 * Every error this system returns is this shape, so it is described once here
 * rather than restated per route. The `code` enum is spread from
 * {@link ERROR_CODES} instead of being listed by hand: a new code is documented
 * the moment it is added, and a renamed one cannot leave a stale value behind.
 *
 * It lives beside the interface rather than in the gateway because the envelope
 * is a platform guarantee, and any service that grows an HTTP surface documents
 * the same shape.
 */
export const PROBLEM_DETAILS_SCHEMA = {
  type: 'object',
  description: `The RFC 7807 error envelope, served as \`${PROBLEM_JSON_CONTENT_TYPE}\`. \`message\` is already translated to the request locale, so a client can show it without knowing any backend error code; \`code\` is the stable value to branch on.`,
  required: ['type', 'title', 'status', 'code', 'message', 'correlationId'],
  additionalProperties: false,
  properties: {
    type: {
      type: 'string',
      description: 'A URI identifying the problem type.',
    },
    title: { type: 'string', description: 'A short, stable problem summary.' },
    status: {
      type: 'integer',
      description: 'The HTTP status code, repeated in the body.',
    },
    code: {
      type: 'string',
      enum: Object.values(ERROR_CODES),
      description: 'The stable machine code the client branches on.',
    },
    detail: {
      type: 'string',
      description: 'Extra context about this occurrence, when there is any.',
    },
    message: {
      type: 'string',
      description: "The message to show the user, in the request's locale.",
    },
    correlationId: {
      type: 'string',
      description:
        'Identifies this request across every service log; quote it in a bug report.',
    },
    errors: {
      type: 'object',
      description:
        'Per field validation messages. Present only when `code` is `validation_failed`.',
      additionalProperties: { type: 'array', items: { type: 'string' } },
    },
    retryAfterSeconds: {
      type: 'integer',
      minimum: 0,
      description:
        'Whole seconds to wait before retrying. Present only when `code` is `rate_limited`. Read this rather than assuming a fixed wait: the limits are enforced per gateway pod, so two requests from the same client can legitimately return different numbers.',
    },
    details: {
      type: 'object',
      additionalProperties: true,
      description: `Machine readable facts about this occurrence. Present when \`code\` is \`line_merge_required\`, \`line_add_needs_choice\`, \`line_category_taken\` or \`line_unit_differs\` on an add, the four codes whose bag is described here. For a zone line rename it carries \`otherLineId\`, \`otherContent\` and \`otherQuantity\`: the line the rename collided with. For a basket line rename it carries \`lists\`, one entry per list where the new name is taken (\`listId\`, \`listName\`, \`zoneName\`, \`otherContent\`, \`otherQuantity\`), and \`basket\`, the basket line it collided with (\`otherLineId\`, \`otherContent\`, \`otherQuantity\`) or null. For \`line_add_needs_choice\` it carries \`lines\`, every line the add meets, above zero and at zero alike, in list position order and at most ${LINE_ADD_CHOICE_MAX} of them (\`lineId\`, \`content\`, \`named\`, \`quantity\`, \`unit\`, \`itemIds\`, \`productGroupId\`, \`categoryId\`, \`approvalStatus\`, and \`outcome\` with \`resultingQuantity\`: \`RAISED\` and the quantity the line has once the add is on it, or \`ALREADY_ON_LIST\` and the quantity itself for a line that the choice does not change: one that holds the most a line can, one that the add states 0 for in its own unit or in one that converts to it, or one above 0 whose quantity the caller may not edit, which is an \`APPROVED\` line for a caller with neither \`DECIDE\` nor \`MANAGE\`), and \`newLineOffered\`: send the add again with \`intoLineId\` set to one of them, or, on a typed name only, with \`newLine\` true and the \`categoryId\` of the new line. For \`line_category_taken\` it carries \`lineId\` and \`categoryId\`: the line of that name with no product that already stores that category, null for none. For \`line_unit_differs\` from a product add it carries \`line\`, the line the add met (\`lineId\`, \`content\`, \`unit\`, \`quantity\`), \`unit\`, what the add counted in, and \`index\`, the batch item or null on a single add; the same code from a rename carries none.`,
    },
  },
} as const;

/** The component name the envelope is published under. */
export const PROBLEM_DETAILS_SCHEMA_NAME = 'ProblemDetails';
