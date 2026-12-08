import { freezeRequest } from './history-freeze-v2.mjs';

export function onProvider(body, ctx) {
    const providerId = ctx?.provider?.id;
    const providers = ctx?.options?.providers;
    if (ctx?.protocol !== 'responses' || typeof providerId !== 'string' || !providerId
        || !Array.isArray(providers) || !providers.includes(providerId)) {
        return;
    }
    if (typeof ctx.path === 'string' && !/\/responses\/?$/.test(ctx.path.split('?')[0])) return;

    const compact = (typeof ctx.path === 'string' && ctx.path.endsWith('/responses/compact'))
        || (Array.isArray(body?.input) && body.input.some((item) => item?.type === 'compaction_trigger'));
    const rewritten = freezeRequest(body, { compact, policy: ctx?.options?.policy ?? {} });
    if (rewritten !== body) return rewritten;
}
