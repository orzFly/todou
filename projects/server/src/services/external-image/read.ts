import type { CommentComponent, ExternalImages } from "@todou/shared";
import type { AppContext } from "../../bootstrap.ts";
import { imageAddresses } from "./scan.ts";
import { imageSigner } from "./sign.ts";

/**
 * The `external_images` of one text, to spread beside it as it is handed out
 * (T-1021): signing here needs no question of who may read the text or
 * whether the address is in it, since this is the text and they are reading
 * it. So `texts` has to be what the response carries — a hidden comment's
 * blanked body, never the row's own.
 *
 * With the proxy off nothing is scanned, and nothing is added.
 */
export async function signedImages(
  ctx: AppContext,
  ...texts: string[]
): Promise<{ external_images?: ExternalImages }> {
  if (ctx.config.external_content.image_proxy.origin === undefined) return {};
  const addresses = new Set(texts.flatMap(imageAddresses));
  if (addresses.size === 0) return {};
  const signer = await imageSigner(ctx);
  if (signer === null) return {};
  return {
    external_images: {
      expires_at: signer.expiresAt.toISOString(),
      urls: Object.fromEntries(
        [...addresses].map((href) => [href, signer.sign(href)]),
      ),
    },
  };
}

/** The markdown a comment carries outside its body, as the client draws it. */
export function componentTexts(component: CommentComponent | null): string[] {
  if (component?.type !== "questions") return [];
  return component.questions.flatMap((question) => [
    question.question,
    ...(question.header === undefined ? [] : [question.header]),
    ...question.options.flatMap((option) => [
      option.label,
      ...(option.description === undefined ? [] : [option.description]),
    ]),
  ]);
}
