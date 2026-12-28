"use client";

import { useEffect, useRef } from "react";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading = null;

function loadTurnstile() {
	if (window.turnstile) return Promise.resolve(window.turnstile);
	loading ??= new Promise((resolve, reject) => {
		const script = document.createElement("script");
		script.src = SCRIPT_URL;
		script.async = true;
		script.onload = () => resolve(window.turnstile);
		script.onerror = () => {
			loading = null;
			reject(new Error("Turnstile didn't load"));
		};
		document.head.appendChild(script);
	});
	return loading;
}

// Cloudflare's bot check, inside a form: it adds the cf-turnstile-response field the server action reads. A token works
// once, so a parent gives it a new key after each try to get a fresh one.
export default function WidgetTurnstile({ siteKey }) {
	const ref = useRef(null);
	useEffect(() => {
		let widgetId = null;
		let isGone = false;
		loadTurnstile()
			.then((turnstile) => {
				if (!isGone && ref.current) widgetId = turnstile.render(ref.current, { sitekey: siteKey, size: "flexible" });
			})
			.catch((error) => console.error(error.message));
		return () => {
			isGone = true;
			if (widgetId !== null) window.turnstile?.remove(widgetId);
		};
	}, [siteKey]);
	return <div ref={ref} className="min-h-[65px]" />;
}
