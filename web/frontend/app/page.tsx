"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getStoredUser, isAuthenticated } from "@/lib/auth";

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    if (isAuthenticated()) {
      const user = getStoredUser();
      if (user?.role === "vitrine") {
        router.push("/vitrine");
      } else if (user?.role === "warehouse") {
        router.push("/orders");
      } else {
        router.push("/dashboard");
      }
    } else {
      router.push("/login");
    }
  }, [router]);
  return null;
}
