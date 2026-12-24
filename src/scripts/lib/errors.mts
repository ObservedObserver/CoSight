// Keep system errors and HTTP response status codes separate from human-readable messages.
export function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

export function errorCode(error: unknown) {
    return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
}

/** What a refused request gets back. The code is only there for errors this kit raised itself, never for a system one. */
export function errorBody(error: unknown) {
    const code = errorStatus(error, 0) && errorCode(error);
    return { error: errorMessage(error), ...(code && { code }) };
}

export function errorStatus(error: unknown, fallback: number) {
    return error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : fallback;
}
