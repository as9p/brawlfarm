/**
 * A failure the user can read.
 *
 * The API's `detail` is printed verbatim, because it was written for a person: "adb did
 * not answer", "Stop Pie64 before removing it". A 422 adds one line per field. Anything
 * that is not an ApiError still gets a sentence rather than a stack trace.
 */
import { Button } from "./Button";
import { ApiError } from "../../api/client";

export interface ErrorBlockProps {
  error: unknown;
  onRetry?: () => void;
}

function describe(error: unknown): { detail: string; lines: string[] } {
  if (error instanceof ApiError) return { detail: error.detail, lines: error.lines };
  if (error instanceof Error) return { detail: error.message, lines: [] };
  return { detail: "Request failed", lines: [] };
}

export function ErrorBlock({ error, onRetry }: ErrorBlockProps) {
  const { detail, lines } = describe(error);
  // No card around it: the failure sits in the page body where the content would have
  // been, one line in the bad tone with Retry beside it.
  return (
    <div data-testid="error-block" className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-[13px] text-bad">{detail}</p>
        {onRetry !== undefined && (
          <Button variant="quiet" size="sm" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
      {lines.length > 0 && (
        <ul className="space-y-0.5">
          {lines.map((line) => (
            <li key={line} className="font-mono text-[11px] text-muted">
              {line}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
