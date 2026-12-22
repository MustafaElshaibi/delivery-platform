/** A failed CSV download in the API's envelope shape, so the page can name what happened. */
export const csvFailed = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });
export const csvInvalid = () => csvFailed(400, 'VALIDATION_ERROR', 'Invalid report parameters.');
