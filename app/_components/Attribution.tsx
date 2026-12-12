/* CoinGecko attribution, per the CoinGecko API attribution guide: "On-chain data provided by GeckoTerminal" (linked)
   and the CoinGecko logo linking to the API page with the referral UTM. Placed beside every data set. */
export function Attribution({ fetchedAt, endpoint }: { fetchedAt?: string; endpoint?: string }) {
  return (
    <div className="attribution">
      <span>
        On-chain data provided by{" "}
        <a href="https://www.geckoterminal.com/?utm_source=landed&utm_medium=referral" target="_blank" rel="noopener">
          GeckoTerminal
        </a>
      </span>
      <span aria-hidden="true">·</span>
      <span>Powered by</span>
      <a href="https://www.coingecko.com/en/api?utm_source=landed&utm_medium=referral" target="_blank" rel="noopener" aria-label="Powered by CoinGecko API">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/coingecko-logo.png" alt="CoinGecko" width={79} height={22} />
        <span style={{ marginLeft: 4 }}>API</span>
      </a>
      {endpoint || fetchedAt ? (
        <span className="data" style={{ fontSize: 13 }}>
          {endpoint ? `${endpoint}` : ""}
          {endpoint && fetchedAt ? " · " : ""}
          {fetchedAt ? `fetched ${fetchedAt}` : ""}
        </span>
      ) : null}
    </div>
  );
}
