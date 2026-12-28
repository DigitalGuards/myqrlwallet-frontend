import { SidebarProvider } from "@/components/UI/sidebar"
import { AppSidebar } from "@/components/Core/Layout/app-sidebar"
import Footer, { FooterLinks } from "@/components/Core/Layout/Footer"
import MobileNav from "@/components/Core/Layout/MobileNav"
import MyQRLWalletLogo from "@/components/Core/Header/MyQRLWalletLogo/MyQRLWalletLogo"

export default function Layout({ children }: { children: React.ReactNode }) {
    return (
        <SidebarProvider>
            <div className="flex min-h-svh flex-col w-full">
                {/* Only an iPhone shows this picture, right behind the words of a
                    page: its touch scrolling lifts it above the page color. So it
                    stays a hint. */}
                <img
                    className="pointer-events-none fixed left-0 top-0 -z-10 h-96 w-96 -translate-x-8 sm:scale-150 overflow-hidden opacity-4"
                    src="/tree.svg"
                    alt=""
                    aria-hidden="true"
                />
                {/* The side menu carries the mark. A phone has no side menu, so it
                    gets its own slim top bar. */}
                <header className="sticky top-0 z-20 flex items-center justify-center border-b border-b-foreground/10 bg-background py-3 md:hidden">
                    <MyQRLWalletLogo size="sm" />
                </header>
                <div className="flex h-full">
                    {/* The menu stands in the row, so the page starts where the
                        menu's longest word ends, in every language. */}
                    <div className="hidden md:flex">
                        <AppSidebar />
                    </div>
                    {/* Room for the bar at the bottom. It belongs to the page, which cuts
                        off what sticks out: shadows need a place to end. */}
                    <main className="flex-1 pb-20 overflow-x-hidden">
                        {children}
                        {/* On mobile the nav links live in the page flow, not a fixed
                            footer, so they don't collide with the bottom tab bar. */}
                        <FooterLinks className="md:hidden py-6" />
                    </main>
                </div>
                <MobileNav />
                <Footer />
            </div>
        </SidebarProvider>
    )
}
