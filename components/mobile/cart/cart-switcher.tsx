"use client";

import React from "react";
import { useNativeShell } from "@/components/mobile/native-shell-provider";

// Web Components
import { Navbar } from "@/components/sections/navbar";
import { Footer } from "@/components/sections/footer";
import { CartView } from "@/components/shop/cart-view";

// Mobile Components
import { MobileCartView } from "@/components/mobile/cart/mobile-cart-view";

export function CartSwitcher() {
  const { isMobile } = useNativeShell();

  if (isMobile) {
    return <MobileCartView />;
  }

  return (
    <>
      <Navbar />
      <main id="main-content" className="mx-auto max-w-[1200px] px-6 py-8">
        <h1 className="mb-6 text-3xl font-extrabold tracking-[-0.03em] text-ink sm:text-4xl">Your Cart</h1>
        <CartView />
      </main>
      <Footer />
    </>
  );
}

