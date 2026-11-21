"use client";

import {useEffect, useState} from "react";

/** True after the first client render; used to keep wallet markup out of server HTML. */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted;
}
