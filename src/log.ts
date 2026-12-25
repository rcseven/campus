type Fields = Record<string, unknown>;

/** One JSON object per line, so a cloud host can search the log. Never pass answers, passwords or addresses with a password. */
const write = (level: 'info' | 'error', message: string, fields: Fields): void => {
	process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), level, message, ...fields })}\n`);
};

export const log = {
	info: (message: string, fields: Fields = {}): void => write('info', message, fields),
	error: (message: string, error: unknown, fields: Fields = {}): void =>
		write('error', message, { ...fields, error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error) })
};
