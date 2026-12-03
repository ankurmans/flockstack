"use client";

import { useState, useTransition } from "react";
import { changeApexWebsiteAction } from "@/app/(app)/domains/actions";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { WEBSITE_CHECK_QUERY, WEBSITE_PROOF_HEADER } from "@/lib/website-check-headers";

async function verifyHost(host) {
	const response = await fetch(`https://${host}/?${WEBSITE_CHECK_QUERY}=1`, {
		method: "HEAD", credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
	});
	const proof = response.headers.get(WEBSITE_PROOF_HEADER);
	if (!response.ok || !proof) throw new Error("Website route did not answer");
	return proof;
}

export default function FormApexWebsite({ id, host, prepared, ready, active, wwwRequested, wwwRedirected, canCheck }) {
	const [redirectWww, setRedirectWww] = useState(wwwRequested);
	const [pending, startTransition] = useTransition();

	function submit(operation) {
		startTransition(async () => {
			const input = { id, operation, redirectWww };
			if (operation === "activate") {
				try {
					input.proof = await verifyHost(host);
					if (redirectWww) input.wwwProof = await verifyHost(`www.${host}`);
				} catch {
					toast.error("The website did not answer over HTTPS. Check the DNS records and certificate, then try again.");
					return;
				}
			}
			const result = await changeApexWebsiteAction(input);
			if (result.error) toast.error(result.error);
			else if (operation === "activate") toast.success(`https://${host} is the primary website.`);
			else if (operation === "rollback") toast.success("The previous website address is primary again.");
			else toast.success("Website setup checked.");
		});
	}

	return (
		<div className="flex flex-col gap-3 border-t border-border/60 px-4 py-4">
			<div>
				<p className="text-sm font-medium">Bare-domain website</p>
				<p className="break-all font-mono text-sm">https://{host}</p>
				<p className="text-xs text-muted-foreground">
					{active ? "Primary website and email links" : "Prepare DNS and HTTPS before making this the primary website."}
				</p>
			</div>
			{canCheck && (
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" checked={redirectWww} onChange={(event) => setRedirectWww(event.target.checked)} disabled={pending} />
					Redirect website visits from www.{host}{wwwRedirected ? " (on)" : ""}
				</label>
			)}
			<div className="flex flex-wrap gap-2">
				{canCheck && (!prepared || redirectWww !== wwwRequested) && (
					<Button variant="outline" size="sm" disabled={pending} onClick={() => submit("prepare")}>
						{prepared ? "Save www setup" : "Prepare bare domain"}
					</Button>
				)}
				{canCheck && prepared && (
					<Button variant="outline" size="sm" disabled={pending} onClick={() => submit("check")}>Check website DNS</Button>
				)}
				{canCheck && ready && redirectWww === wwwRequested && (!active || redirectWww !== wwwRedirected) && (
					<Button size="sm" disabled={pending} onClick={() => submit("activate")}>
						{active ? "Update redirect" : "Make primary"}
					</Button>
				)}
				{active && (
					<Button variant="outline" size="sm" disabled={pending} onClick={() => submit("rollback")}>Restore previous address</Button>
				)}
			</div>
		</div>
	);
}
