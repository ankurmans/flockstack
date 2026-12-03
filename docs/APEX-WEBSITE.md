# Bare-domain newsletter websites

On FlockStack Cloud, a newsletter can use `https://example.com` or a subdomain such as `https://news.example.com`. Adding a domain still defaults to `news.example.com`. A sending-only domain still leaves the website on its current address. A bare-domain website uses the existing Cloudflare for SaaS hostname, validation and regional Worker configuration. Self-hosted installations without this configuration keep the existing subdomain setup.

## DNS records

Use the target displayed on the **Domains** page. For a US account the Cloud target is `sites.flockstack.io`, and for an EU account it is `sites-eu.flockstack.io`.

| DNS setup | Type | Name | Value | Setting |
| --- | --- | --- | --- | --- |
| Cloudflare authoritative DNS | CNAME | `@` | Your regional target | DNS only. Cloudflare automatically flattens this apex record. |
| Another authoritative DNS provider with equivalent flattening | ALIAS, ANAME, or flattened CNAME, as offered by your provider | `@` | Your regional target | The record must resolve the target dynamically, preserve other apex records such as MX and TXT, and pass the HTTPS check. |
| Optional www address | CNAME | `www` | Your regional target | Use DNS only on Cloudflare. Keep the existing record if it already points there. |
| Cloudflare hostname or certificate verification | TXT | The name displayed in Domains | The value displayed in Domains | Add each record shown for the bare domain and, if used, www. |

Add the apex ownership and certificate TXT records first. They allow Cloudflare to validate the hostname and issue its certificate before you switch apex traffic. The certificate TXT records can take a few moments to appear, so check website DNS again if they are missing. A flattened apex may return A and AAAA answers to DNS queries. Confirm the configured hostname target in the DNS dashboard. [Cloudflare CNAME flattening setup](https://developers.cloudflare.com/dns/cname-flattening/set-up-cname-flattening/) · [Cloudflare for SaaS hostname setup](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/getting-started/)

If your DNS provider accepts only A or AAAA records at `@`, use a subdomain or move authoritative DNS to a provider that supports flattening. Cloudflare's separately provisioned Apex Proxying feature uses static prefixes allocated to the SaaS account or its BYOIP addresses. FlockStack's CNAME setup supplies no such addresses. Copying a resolved FlockStack IP into an A or AAAA record will not create a supported setup. [Cloudflare Apex Proxying](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/apex-proxying/)

## Move an existing newsletter

1. In **Domains**, use **Prepare bare domain** on the newsletter's existing sending domain. Check the preview. Select the optional www setup if you want a permanent redirect for public website visits. For a new domain, select **Bare domain** in **Add your domain**, then connect the newsletter by using a verified From address at that domain.
2. Add the DNS records shown under **Bare-domain website** and, if needed, **Optional www redirect**. Replace conflicting website A, AAAA or CNAME records at the apex after saving their exact settings for rollback. Preserve the current newsletter hostname, its certificate and DNS, and all email authentication and mailbox records. Keep DMARC, DKIM, SPF and MX, including the return-path records. Use the DNS provider's apex-only flattening to avoid flattening the DKIM CNAMEs. If the apex already serves another website or redirects to the old newsletter host, coordinate replacement of that website or redirect before proceeding.
3. Choose **Check website DNS** until Cloudflare has verified ownership and the TLS certificate is active. DNS propagation, certificate issuance and a restrictive CAA policy can delay this step. Fix the DNS or certificate issue and check again. If Cloudflare reports a conflict, confirm ownership and the region of the existing custom hostname before asking FlockStack support to resolve it.
4. Open the bare domain over HTTPS without following redirects. Verify the newsletter home and signup form, then check a published issue, `/feed.xml` and `/sitemap.xml` if the site has public issues. While staging, their canonical links still use the existing address. Check for DNS-provider rules on either hostname. Remove any apex-to-www redirect before enabling the opposite redirect.
5. Choose **Make primary**. The dashboard checks HTTPS on the bare domain and on www if you selected the redirect, then makes the change. Both hostnames remain served. New website and email links use the bare domain. With redirect enabled, public website GET and HEAD requests on www return a permanent 308 with their original path and query. Existing confirmation, unsubscribe, tracking and reader-session URLs keep their old host and bypass the website redirect. Keep the previous hostname's DNS, certificate and Worker route while previously sent email links must work.

## REST API

Use **List domains** (`GET /api/v1/domains`) to get the sending domain ID and setup status. For a new domain, send `{"domain":"example.com","archiveHost":"example.com","redirectWww":true}` to `POST /api/v1/domains`. Use a dashboard owner session or a full-access, account-wide API key to change the domain. Website operations on an existing sending domain use `POST /api/v1/domains/{id}/apex`.

| Operation | Body |
| --- | --- |
| Prepare | `{"operation":"prepare","redirectWww":true}` |
| Check | `{"operation":"check"}` |
| Activate, with www redirect | `{"operation":"activate","redirectWww":true,"proof":"<apex proof>","wwwProof":"<www proof>"}` |
| Activate, serving www directly | `{"operation":"activate","proof":"<apex proof>"}` |
| Roll back | `{"operation":"rollback"}` |

Get each proof from the `x-flockstack-website-proof` header of a **successful** HTTPS `HEAD /?flockstack-website-check=1` on the corresponding host. Use HTTPS with certificate verification and without following redirects. Proofs are specific to the host and publication and expire in five minutes. Activation checks the Cloudflare status again. You can retry prepare/check after a transient failure, and activation with fresh proofs. To enable www later, prepare with `redirectWww:true`, finish its DNS and certificate setup, then activate with its proof.

## Rollback

In **Domains**, choose **Restore previous address**, or send `{"operation":"rollback"}` to the API. This clears the www redirect and restores the old custom hostname (or the newsletter's shared address for a new bare-only setup). Check the previous address, canonical tags, feed and sitemap, and check both hosts with a disposable signup and signed test-email links. Some clients may already have followed or cached the permanent redirect. Keep both hostname routes, certificates and DNS records during rollback so the apex can still serve visitors and email links created during the cutover. If the apex previously served another site and no apex email links have gone out, you can restore its previous DNS and redirect rules after switching the newsletter back.
