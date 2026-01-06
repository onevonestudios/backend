# OAuth Authentication Setup Guide

This guide explains how to set up OAuth authentication for Twitch, Discord, and EA accounts.

## Overview

The backend supports OAuth login/registration through three providers:
- **Twitch** - For Twitch account authentication
- **Discord** - For Discord account authentication  
- **EA** - For Electronic Arts account authentication

## Environment Variables

Add the following to your `.env` file:

```env
# Twitch OAuth
TWITCH_CLIENT_ID=your_twitch_client_id
TWITCH_CLIENT_SECRET=your_twitch_client_secret

# Discord OAuth
DISCORD_CLIENT_ID=your_discord_client_id
DISCORD_CLIENT_SECRET=your_discord_client_secret

# EA OAuth
EA_CLIENT_ID=your_ea_client_id
EA_CLIENT_SECRET=your_ea_client_secret
```

## Provider Setup Instructions

### Twitch OAuth Setup

1. **Create a Twitch Developer Account**
   - Go to https://dev.twitch.tv/console/apps
   - Sign in with your Twitch account

2. **Register Your Application**
   - Click "Register Your Application"
   - Fill in:
     - **Name**: Your application name (e.g., "TouchlineHQ")
     - **OAuth Redirect URLs**: `http://localhost:3001/auth/twitch/callback` (development)
     - **Category**: Choose appropriate category
   - Click "Create"

3. **Get Credentials**
   - Copy the **Client ID**
   - Click "New Secret" to generate a **Client Secret**
   - Add these to your `.env` file

4. **Scopes Used**
   - `user:read:email` - To access user email

### Discord OAuth Setup

1. **Create a Discord Application**
   - Go to https://discord.com/developers/applications
   - Click "New Application"
   - Enter application name and click "Create"

2. **Configure OAuth2**
   - Go to "OAuth2" → "General"
   - Add Redirect URL: `http://localhost:3001/auth/discord/callback`
   - Copy the **Client ID**
   - Click "Reset Secret" to generate a **Client Secret**
   - Add these to your `.env` file

3. **Scopes Used**
   - `identify` - Basic user information
   - `email` - User email address

### EA OAuth Setup

**Note**: EA uses Epic Games OAuth infrastructure. You may need to register through Epic Games Developer Portal.

1. **Create an Epic Games Developer Account**
   - Go to https://dev.epicgames.com/
   - Sign up or log in

2. **Register Your Application**
   - Navigate to the Developer Portal
   - Create a new product/application
   - Configure OAuth settings:
     - **Redirect URI**: `http://localhost:3001/auth/ea/callback`
   - Copy the **Client ID** and **Client Secret**
   - Add these to your `.env` file

3. **Scopes Used**
   - `basic.identity` - Basic user identity
   - `basic.profile` - User profile information

**Important**: EA OAuth endpoints may vary. The implementation uses:
- Authorization: `https://www.ea.com/connect/authorize`
- Token: `https://api.origin.com/auth/oauth2/token`
- User Info: `https://api.origin.com/users/me`

You may need to adjust these endpoints based on EA's current API documentation.

## API Endpoints

### Initiate OAuth Flow

- **Twitch**: `GET /auth/twitch?redirect=<optional_frontend_url>`
- **Discord**: `GET /auth/discord?redirect=<optional_frontend_url>`
- **EA**: `GET /auth/ea?redirect=<optional_frontend_url>`

These endpoints redirect users to the provider's authorization page.

### OAuth Callbacks

- **Twitch**: `GET /auth/twitch/callback?code=<code>&state=<state>`
- **Discord**: `GET /auth/discord/callback?code=<code>&state=<state>`
- **EA**: `GET /auth/ea/callback?code=<code>&state=<state>`

These endpoints handle the OAuth callback and:
1. Exchange authorization code for access token
2. Fetch user information from provider
3. Create or update user account
4. Generate JWT tokens
5. Redirect to frontend with tokens

## Frontend Integration

### Redirect Flow

1. User clicks "Login with Twitch/Discord/EA"
2. Frontend redirects to: `GET /auth/{provider}?redirect=<frontend_callback_url>`
3. User authorizes on provider's site
4. Provider redirects to backend callback
5. Backend processes OAuth and redirects to: `<frontend_callback_url>?token=<jwt>&refreshToken=<refresh_token>`
6. Frontend stores tokens and logs user in

### Example Frontend Code

```typescript
// Initiate OAuth
const loginWithTwitch = () => {
  const redirectUrl = encodeURIComponent('http://localhost:3001/auth/callback');
  window.location.href = `http://localhost:3000/auth/twitch?redirect=${redirectUrl}`;
};

// Handle callback
const urlParams = new URLSearchParams(window.location.search);
const token = urlParams.get('token');
const refreshToken = urlParams.get('refreshToken');

if (token) {
  localStorage.setItem('accessToken', token);
  localStorage.setItem('refreshToken', refreshToken);
  // Redirect to dashboard
}
```

## Database Schema

OAuth accounts are stored in the `OAuthAccount` table with:
- `provider`: TWITCH, DISCORD, or EA
- `providerId`: User ID from the provider
- `email`, `username`, `displayName`, `avatarUrl`: User information
- `accessToken`, `refreshToken`: OAuth tokens (encrypted in production)
- Linked to `User` table

## Security Considerations

1. **State Parameter**: Implement CSRF protection using state parameter (currently simplified)
2. **Token Storage**: OAuth tokens are stored in database - encrypt them in production
3. **HTTPS**: Always use HTTPS in production for OAuth redirects
4. **Secrets**: Never expose Client Secrets in client-side code
5. **Token Expiration**: Handle token refresh for long-lived sessions

## Testing

1. Start the backend server
2. Navigate to `http://localhost:3000/auth/twitch` (or discord/ea)
3. Complete OAuth flow
4. Verify user is created/updated in database
5. Verify JWT tokens are returned

## Troubleshooting

### Common Issues

1. **"OAuth is not configured"**
   - Check that environment variables are set correctly
   - Restart the server after adding env vars

2. **"Invalid redirect URI"**
   - Ensure redirect URI in provider settings matches exactly
   - Check for trailing slashes and protocol (http vs https)

3. **"Failed to fetch user information"**
   - Verify scopes are correctly requested
   - Check provider API documentation for changes

4. **EA OAuth not working**
   - EA OAuth endpoints may have changed
   - Check EA/Epic Games developer documentation
   - May need to use Epic Games OAuth instead

## Production Deployment

1. Update redirect URIs to production URLs
2. Use HTTPS for all OAuth flows
3. Encrypt OAuth tokens in database
4. Implement proper state parameter validation
5. Set up token refresh mechanisms
6. Monitor OAuth callback endpoints for errors

