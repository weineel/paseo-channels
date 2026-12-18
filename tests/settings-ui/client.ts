export { useRpc, useSubscription } from '../../node_modules/@getpaseo/plugin/dist/client/rpc-context.js';
export {
  defineTranslations,
  useTranslation,
} from '../../node_modules/@getpaseo/plugin/dist/client/translations.js';

export async function openExternalUrl(url: string) {
  document.getElementById('root')!.dataset.externalUrl = url;
}
