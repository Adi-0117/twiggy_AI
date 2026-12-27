import type { z } from "zod";
import type { profile } from "./store.ts";

export type UserProfile = z.infer<typeof profile>;
export type Dish = {
  id: string;
  name: string;
  restaurant_id: string;
  price: number;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
  spice_level: number;
  prep_minutes: number;
  rating: number;
};
export type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  is_open: boolean;
  price_band: number;
};
export type CartLine = { dish_id: string; quantity: number };
export type CartItem = Dish & {
  restaurant: string;
  quantity: number;
  eta_minutes: number;
};
export type Cart = {
  items: CartItem[];
  total: number;
  revision: number;
  eta_minutes: number;
};
export type OrderPreview = Cart & {
  confirmation_id: string;
  expires_at: number;
  requires_extra_approval: boolean;
  second?: boolean;
};
export type Order = Cart & {
  order_id: string;
  confirmation_id: string;
  placed_at: number;
  duration: number;
  cancelled_at?: number;
  address: string;
};
export type ConversationContext = {
  limit?: number;
  max_price?: number;
  max_eta?: number;
  min_spice?: number;
  max_spice?: number;
  veg?: boolean;
  non_veg?: boolean;
  jain?: boolean;
  exclude?: string[];
  last?: string;
  pick?: string;
  quantity?: number;
  replace?: boolean;
  also?: CartLine[];
  shown?: { id: string; eta_minutes: number }[];
  seen?: string[];
  which?: string;
  asked?: boolean;
  dish?: string;
  place?: string;
  cuisine?: string;
  without?: string[];
  noSweets?: boolean;
  missed?: string;
  bundle?: { dish: string; quantity: number }[];
  resume?:
    (CartLine & { replacement_id?: string }) | { pick: true; quantity: number };
};
export type Exchange = {
  user: string;
  genie: string;
  cards?: { id: string; eta_minutes: number }[];
  steps?: { tool: string; summary: string }[];
};
export type AccountState = {
  profile: UserProfile;
  cart: CartLine[];
  orders: Order[];
  pending?: OrderPreview;
  revision: number;
  context: ConversationContext;
  evaluation: boolean;
  avoid?: string[];
  talk?: Exchange[];
};
export type ToolResult = { ms: number; summary: string; failed?: boolean };
export type AgentEvent =
  | { tool: string; args: Record<string, unknown> }
  | { result: ToolResult }
  | { text: string }
  | { notice: string }
  | { usage: unknown }
  | { preview: OrderPreview }
  | {
      dishes: (Dish & { restaurant: string; eta_minutes: number })[];
      rationale?: string;
    };
