export type Role = "BIDDER" | "AUCTIONEER";

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  message: string;
  user: User;
}

export interface CurrentUserResponse {
  userId: string;
  name?: string;
  role: Role;
}

export interface LogoutResponse {
  message: string;
}

export interface AuthenticatedUser {
  id: string;
  name?: string;
  role: Role;
}
