// Keep system errors and HTTP response status codes separate from human-readable messages.
export function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

export function errorCode(error: unknown) {
    return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
}

export function errorStatus(error: unknown, fallback: number) {
    return error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : fallback;
}
