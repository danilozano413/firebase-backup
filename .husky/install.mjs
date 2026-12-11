// Installs the git hooks on `npm install`.
// Skipped in CI and in production installs, and when husky itself is not
// installed (for example `npm install --omit=dev`), so `prepare` never fails
// because of the hooks.
if (process.env.CI === 'true' || process.env.NODE_ENV === 'production') {
    process.exit(0);
}

try {
    const { default: husky } = await import('husky');
    const message = husky();
    if (message) {
        console.log(message);
    }
} catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') {
        throw error;
    }
}
