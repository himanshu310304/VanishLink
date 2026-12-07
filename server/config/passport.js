// server/config/passport.js
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const User = require('../models/User');
const { getConfig } = require('./env');

const { googleClientId, googleClientSecret, googleCallbackUrl } = getConfig();

if (googleClientId && googleClientSecret) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: googleClientId,
        clientSecret: googleClientSecret,
        callbackURL: googleCallbackUrl,
        passReqToCallback: true,
      },
      async (req, accessToken, refreshToken, profile, done) => {
        try {
          const rawEmail = profile.emails?.[0]?.value;
          if (!rawEmail) {
            return done(new Error('No email from Google'), null);
          }
          const email = rawEmail.trim().toLowerCase();

          const state = req.query.state;
          let user = await User.findOne({ email });

          if (state === 'login') {
            if (!user) {
              return done(null, false, { message: 'no_account' });
            }
            if (user.status === 'banned') {
              return done(null, false, { message: 'account_banned' });
            }
            if (user.role === 'admin') {
              return done(null, false, { message: 'use_admin_login' });
            }
            user.lastLoginAt = new Date();
            await user.save();
            return done(null, user);
          }

          if (state === 'register') {
            if (user) {
              return done(null, false, { message: 'account_exists' });
            }
            user = await User.create({
              name: profile.displayName || email.split('@')[0],
              email,
              authProvider: 'google',
              providerId: profile.id,
              password: null,
              role: 'user',
              status: 'active',
            });
            return done(null, user);
          }

          return done(new Error('Invalid OAuth state'), null);
        } catch (err) {
          return done(err, null);
        }
      }
    )
  );
}

passport.serializeUser((user, done) => {
  done(null, user._id);
});

passport.deserializeUser(async (id, done) => {
  try {
    const user = await User.findById(id);
    done(null, user);
  } catch (err) {
    done(err, null);
  }
});

module.exports = passport;
