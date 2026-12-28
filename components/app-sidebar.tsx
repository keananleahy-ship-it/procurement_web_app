'use client'

import { useState } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { authClient } from '@/lib/auth-client'
import { cn } from '@/lib/utils'
import {
  LayoutDashboard,
  Package,
  Store,
  MapPin,
  Tags,
  LogOut,
  GitCompareArrows,
  Target,
  Upload,
  Users,
  BarChart3,
  PiggyBank,
  ReceiptText,
  ClipboardCheck,
  Database,
  Wrench,
  ChevronRight,
  ListChecks,
  type LucideIcon,
} from 'lucide-react'
import { type Role, ROLE_LABELS, isValidationOnly } from '@/lib/roles-shared'

type NavItem = { href: string; label: string; icon: LucideIcon }

const primaryNav: NavItem[] = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/opportunities', label: 'Buying Opportunities', icon: Target },
  { href: '/opportunity-tracker', label: 'Opportunity Tracker', icon: ListChecks },
  { href: '/compare', label: 'Compare Products', icon: GitCompareArrows },
  { href: '/savings', label: 'Savings Opportunities', icon: PiggyBank },
  { href: '/billing-audit', label: 'Billing Audit', icon: ReceiptText },
  { href: '/volumes', label: 'Purchase Volumes', icon: BarChart3 },
  { href: '/validation', label: 'Catalog Validation', icon: ClipboardCheck },
]

const utilityNav: NavItem[] = [
  { href: '/imports', label: 'Data Imports', icon: Upload },
  { href: '/prices', label: 'Price Entries', icon: Tags },
  { href: '/products', label: 'Products', icon: Package },
  { href: '/vendors', label: 'Vendors', icon: Store },
  { href: '/locations', label: 'Locations', icon: MapPin },
]

const adminUtilityNav: NavItem[] = [
  { href: '/admin', label: 'User Management', icon: Users },
  { href: '/data-sources', label: 'Data Sources', icon: Database },
]

function isActive(pathname: string, href: string) {
  return href === '/' ? pathname === '/' : pathname.startsWith(href)
}

function NavLink({
  item,
  active,
  nested = false,
}: {
  item: NavItem
  active: boolean
  nested?: boolean
}) {
  const Icon = item.icon
  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-3 rounded-md py-2 text-sm font-medium transition-colors',
        nested ? 'pl-9 pr-3' : 'px-3',
        active
          ? 'bg-sidebar-accent text-sidebar-accent-foreground'
          : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
      )}
    >
      <Icon className="size-4 shrink-0" />
      {item.label}
    </Link>
  )
}

export function AppSidebar({
  userName,
  role,
}: {
  userName: string
  role: Role
}) {
  const pathname = usePathname()
  const router = useRouter()

  // Site champions are confined to Catalog Validation, so their nav shows only
  // that entry. Everyone else sees the full workspace nav.
  const validationOnly = isValidationOnly(role)
  const primaryItems = validationOnly
    ? primaryNav.filter((item) => item.href === '/validation')
    : primaryNav
  const utilityItems = validationOnly
    ? []
    : role === 'admin'
      ? [...utilityNav, ...adminUtilityNav]
      : utilityNav

  const utilityActive = utilityItems.some((item) =>
    isActive(pathname, item.href),
  )
  const [utilitiesOpen, setUtilitiesOpen] = useState(utilityActive)
  const showUtilities = utilitiesOpen || utilityActive

  async function handleSignOut() {
    await authClient.signOut()
    router.push('/sign-in')
    router.refresh()
  }

  return (
    <aside className="flex h-svh w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
      <div className="flex flex-col gap-2 px-5 py-5">
        <div className="flex items-center justify-center rounded-md bg-white px-3 py-2.5">
          <Image
            src="/brand/ace-solutions-logo.jpg"
            alt="ACE Solutions"
            width={1300}
            height={422}
            priority
            className="h-7 w-auto"
          />
        </div>
        <span className="px-0.5 text-xs font-medium text-sidebar-foreground/60">
          Procurement · Vendor Pricing
        </span>
      </div>

      <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-2">
        {primaryItems.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            active={isActive(pathname, item.href)}
          />
        ))}

        {utilityItems.length > 0 && (
          <div className="mt-3 flex flex-col gap-1 border-t border-sidebar-border pt-3">
            <button
              type="button"
              onClick={() => setUtilitiesOpen((open) => !open)}
              aria-expanded={showUtilities}
              aria-controls="sidebar-utilities"
              className={cn(
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                utilityActive
                  ? 'text-sidebar-foreground'
                  : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
              )}
            >
              <Wrench className="size-4 shrink-0" />
              <span className="flex-1 text-left">Utilities</span>
              <ChevronRight
                className={cn(
                  'size-4 shrink-0 transition-transform',
                  showUtilities && 'rotate-90',
                )}
                aria-hidden="true"
              />
            </button>
            {showUtilities && (
              <div id="sidebar-utilities" className="flex flex-col gap-1">
                {utilityItems.map((item) => (
                  <NavLink
                    key={item.href}
                    item={item}
                    active={isActive(pathname, item.href)}
                    nested
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </nav>

      <div className="border-t border-sidebar-border p-3">
        <div className="flex items-center gap-3 rounded-md px-3 py-2">
          <div className="flex size-8 items-center justify-center rounded-full bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground">
            {userName.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{userName}</p>
            <p className="truncate text-xs text-sidebar-foreground/60">
              {ROLE_LABELS[role]}
            </p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign out"
            className="rounded-md p-1.5 text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </aside>
  )
}
