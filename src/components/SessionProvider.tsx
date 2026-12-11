"use client";
// src/components/SessionProvider.tsx
import { SessionProvider } from "next-auth/react";
import React from "react";

export default function NextAuthSessionProvider({ children }: { children: React.ReactNode }) {
    return (
        <SessionProvider
            refetchOnWindowFocus={false}
            refetchInterval={0}
            refetchWhenOffline={false}
        >
            {children}
        </SessionProvider>
    );
}