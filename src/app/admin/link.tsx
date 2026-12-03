import NextLink from "next/link";

/**
 * A link that doesn't load its page ahead. The firewall allows 30 requests a minute per address under /admin, against
 * guessing its password, and Next loads every link it sees twice. Use this one for links inside /admin.
 */
export function Link(props: React.ComponentProps<typeof NextLink>) {
  return <NextLink {...props} prefetch={false} />;
}
