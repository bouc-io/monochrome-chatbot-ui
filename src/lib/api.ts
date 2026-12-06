import axios from "axios";
import { guardSession } from "@/lib/sessionGuard";

// Creating an instance for axios to be used by the token interceptor service
const instance = guardSession(
  axios.create({
    // Cookie-only (Phase 14): the session cookie is the API credential.
    withCredentials: true,
    baseURL: `${import.meta.env.VITE_API_URL}/`,
    headers: {
      "Content-Type": "application/json",
    },
  }),
);

export default instance;
