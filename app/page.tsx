import { cookies, headers } from "next/headers";
import Disqueria from "@/components/Disqueria";
import { pickLocale } from "@/lib/i18n/pick";

export default async function Page() {
  const locale = pickLocale((await cookies()).get("subsuelo_locale")?.value, (await headers()).get("accept-language"));
  return <Disqueria initialLocale={locale} />;
}
