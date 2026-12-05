"use client";
//src\components\FireworkSessionGuard.tsx
import { useEffect } from "react";
import { useSession } from "next-auth/react";
export default function FireworkSessionGuard() {
  const { status } = useSession();
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (status === "authenticated") {
      document.body.setAttribute("data-auth-fireworks-blocked", "true");
    } else {
      document.body.removeAttribute("data-auth-fireworks-blocked");
    }
    window.dispatchEvent(new CustomEvent("bg-fireworks-state-change"));
    return () => {
      document.body.removeAttribute("data-auth-fireworks-blocked");
      window.dispatchEvent(new CustomEvent("bg-fireworks-state-change"));
    };
  }, [status]);
  return null;
}