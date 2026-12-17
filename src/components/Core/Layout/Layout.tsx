import { SidebarProvider } from "@/components/UI/sidebar"
import { AppSidebar } from "@/components/Core/Layout/app-sidebar"
import Footer, { FooterLinks } from "@/components/Core/Layout/Footer"
import DonationLine from "@/components/Core/Layout/DonationLine"
import MobileNav from "@/components/Core/Layout/MobileNav"
import MyQRLWalletLogo from "@/components/Core/Header/MyQRLWalletLogo/MyQRLWalletLogo"

export default function Layout({ children }: { children: React.ReactNode }) {
    return (
        <SidebarProvider>
            <div className="flex min-h-svh flex-col w-full">
                <img
                    className="pointer-events-none fixed left-0 top-0 -z-10 h-96 w-96 -translate-x-8 sm:scale-150 overflow-hidden opacity-10"
                    src="/tree.svg"
                    alt=""
                    aria-hidden="true"
                />
                {/* Desktop carries the mark in the sidebar rail; mobile hides
                    that rail entirely (see below), so it gets its own slim
                    top bar instead. */}
                <header className="sticky top-0 z-20 flex items-center justify-center border-b border-b-foreground/10 bg-background/85 py-3 backdrop-blur-lg md:hidden">
                    <MyQRLWalletLogo size="sm" />
                </header>
                <div className="flex h-full">
                    <div className="hidden md:block">
                        <AppSidebar />
                    </div>
                    <main className="flex-1 mb-20 md:mb-20 md:ml-20 overflow-x-hidden">
                        {children}
                        {/* On mobile the nav links live in the page flow, not a fixed
                            footer, so they don't collide with the bottom tab bar. */}
                        <FooterLinks className="md:hidden py-6" />
                        {/* Hosted web wallet only (renders nothing in the app and desktop builds). */}
                        <DonationLine className="pb-6 md:pb-4" />
                    </main>
                </div>
                <MobileNav />
                <Footer />
            </div>
        </SidebarProvider>
    )
}
