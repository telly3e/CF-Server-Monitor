<template>
  <div id="login-overlay" class="login-overlay">
    <div class="login-container">
      <div class="login-header">
        <div class="login-brand-badge" aria-hidden="true">
          <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>
          </svg>
        </div>
        <div class="login-title">{{ trans.adminPanel }}</div>
      </div>
      <form @submit.prevent="$emit('login')">
        <div v-if="isMultipleMode" class="login-form-group">
          <label class="login-label">{{ trans.apiEndpoint }}</label>
          <select :value="selectedApiIndex" class="login-input" :disabled="loginLoading" @change="$emit('api-index-change', Number($event.target.value))">
            <option
              v-for="(base, index) in apiBases"
              :key="index"
              :value="index"
            >
              [{{ index }}] {{ base }}
            </option>
          </select>
        </div>
        <div class="login-form-group">
          <label class="login-label">{{ trans.username }}</label>
          <input type="text" name="username" autocomplete="username" v-model="loginForm.username" required class="login-input" placeholder="admin">
        </div>
        <div class="login-form-group last">
          <label class="login-label">{{ trans.password }}</label>
          <div class="password-input-wrapper">
            <input :type="passwordVisible.login ? 'text' : 'password'" name="password" autocomplete="current-password" v-model="loginForm.password" required class="login-input">
            <button type="button" class="password-toggle" @click="$emit('toggle-password', 'login')" :aria-label="passwordVisible.login ? 'Hide password' : 'Show password'">
              <EyeOff v-if="passwordVisible.login" :size="15" />
              <Eye v-else :size="15" />
            </button>
          </div>
        </div>
        <div v-if="captchaProvider === 'pow' && (turnstileLoginEnabled || (turnstileEnabled && !turnstileVerified))" class="login-form-group">
          <PowCaptcha
            ref="powCaptchaRef"
            :api-index="selectedApiIndex"
            :labels="{
              idle: trans.powIdle,
              verifying: trans.powVerifying,
              verified: trans.powVerified,
              failed: trans.powFailed
            }"
            @verified="$emit('pow-verified', $event)"
            @error="$emit('pow-error', $event)"
            @reset="$emit('pow-reset')"
          />
        </div>
        <div v-else-if="turnstileSiteKey && (turnstileLoginEnabled || (turnstileEnabled && !turnstileVerified))" class="login-form-group">
          <div id="admin-turnstile-container"></div>
        </div>
        <div v-if="loginError" id="login-error" class="login-error">{{ loginError }}</div>
        <button type="submit" class="login-btn" :disabled="loginLoading">
          <Loader2 v-if="loginLoading" class="ui-icon ui-spin" :size="16" />
          <span>{{ trans.login }}</span>
        </button>
        <button type="button" class="login-btn passkey-login-btn" :aria-busy="!!passkeyStatus" :disabled="loginLoading || !passkeyAvailable" @click="$emit('passkey-login')">
          <Loader2 v-if="passkeyStatus" class="ui-icon ui-spin" :size="15" />
          <KeyRound v-else class="ui-icon" :size="15" />
          <span>{{ passkeyStatus === 'preparing' ? trans.passkeyPreparing : passkeyStatus ? trans.passkeyVerifying : trans.passkeyLogin }}</span>
        </button>
        <p v-if="passkeyStatus === 'browser'" class="passkey-login-hint" role="status" aria-live="polite">{{ trans.passkeyBrowserPrompt }}</p>
      </form>
    </div>
    <Footer />
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { Eye, EyeOff, KeyRound, Loader2 } from '@lucide/vue'
import Footer from '../../../components/Footer.vue'
import PowCaptcha from '../../../components/PowCaptcha.vue'

const powCaptchaRef = ref(null)

defineProps({
  trans: { type: Object, required: true },
  isMultipleMode: { type: Boolean, default: false },
  apiBases: { type: Array, default: () => [] },
  selectedApiIndex: { type: Number, default: 0 },
  loginForm: { type: Object, required: true },
  passwordVisible: { type: Object, required: true },
  loginError: { type: String, default: '' },
  loginLoading: { type: Boolean, default: false },
  passkeyAvailable: { type: Boolean, default: false },
  passkeyStatus: { type: String, default: '' },
  captchaProvider: { type: String, default: 'turnstile' },
  turnstileSiteKey: { type: String, default: '' },
  turnstileLoginEnabled: { type: Boolean, default: false },
  turnstileEnabled: { type: Boolean, default: false },
  turnstileVerified: { type: Boolean, default: false }
})

defineEmits(['login', 'passkey-login', 'toggle-password', 'api-index-change', 'pow-verified', 'pow-error', 'pow-reset'])

defineExpose({
  resetPow: () => powCaptchaRef.value?.reset()
})
</script>

<style scoped>
.passkey-login-hint { margin: 8px 0 0; font-size: 0.85em; opacity: 0.75; }
</style>
