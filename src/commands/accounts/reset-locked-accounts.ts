import { GluegunCommand } from 'gluegun'
import { Toolbox } from 'gluegun/build/types/domain/toolbox'
import { chromium, Browser, Page } from 'playwright'
import * as path from 'path'

const command: GluegunCommand = {
  name: 'reset-locked-accounts',
  description:
    'Reset passwords for locked MEGA accounts using browser automation',
  run: async (toolbox) => {
    const { print, filesystem } = toolbox

    // Check if accounts file exists
    const accountsFile = path.join(
      process.cwd(),
      'generated',
      'accounts-inactive.csv'
    )
    if (!filesystem.exists(accountsFile)) {
      print.error('accounts-inactive.csv not found in generated directory')
      return
    }

    const processor = new MegaLoginReset(toolbox)
    await processor.run()
  },
}

class MegaLoginReset {
  private browser: Browser | null = null
  private page: Page | null = null
  private accounts: any[] = []
  private updatedAccounts: any[] = []
  private toolbox: any

  constructor(toolbox: any) {
    this.toolbox = toolbox
  }

  async init(): Promise<void> {
    const { print } = this.toolbox
    
    print.info('🚀 Initializing browser...')
    
    try {
      // Launch browser with necessary options
      this.browser = await chromium.launch({
        headless: false, // Set to true for production
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-web-security',
          '--disable-features=VizDisplayCompositor',
        ],
      })

      this.page = await this.browser.newPage()
      await this.page.setViewportSize({ width: 1280, height: 720 })

      // Set user agent to avoid detection
      await this.page.setExtraHTTPHeaders({
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      })
      
      print.success('Browser initialized successfully')
    } catch (error) {
      print.error('Failed to initialize browser:', error.message)
      throw error
    }
  }

  async resetBrowserState(): Promise<void> {
    const { print } = this.toolbox
    
    try {
      print.info('🔄 Resetting browser state...')
      
      if (!this.page) return
      
      // Clear all cookies
      const context = this.page.context()
      await context.clearCookies()
      
      // Clear local storage and session storage
      await this.page.evaluate(() => {
        localStorage.clear()
        sessionStorage.clear()
      })
      
      // Navigate to a blank page to clear any remaining state
      await this.page.goto('about:blank')
      
      print.success('✅ Browser state reset complete')
    } catch (error) {
      print.error('❌ Error resetting browser state:', error.message)
    }
  }

  async loadAccounts(): Promise<void> {
    const { print, filesystem } = this.toolbox
    const accountsFile = path.join(process.cwd(), 'generated', 'accounts-inactive.csv')
    
    try {
      const csvContent = filesystem.read(accountsFile)
      const lines = csvContent.trim().split('\n')
      
      this.accounts = lines.map(line => {
        const [email, password, key, status] = line.split(',')
        return {
          email: email?.trim(),
          password: password?.trim(),
          key: key?.trim(),
          status: status?.trim(),
        }
      }).filter(account => account.email && account.password)
      
      print.info(`Loaded ${this.accounts.length} accounts`)
    } catch (error) {
      print.error('Error loading accounts:', error.message)
      throw error
    }
  }

  async saveAccountsToCSV(): Promise<void> {
    const { print, filesystem } = this.toolbox
    
    const csvContent = this.updatedAccounts
      .map(
        (account) =>
          `${account.email},${account.password},${account.key},${account.status}`
      )
      .join('\n')

    const outputFile = path.join(process.cwd(), 'generated', 'accounts_updated.csv')
    filesystem.write(outputFile, csvContent)
    print.success('Updated accounts saved to generated/accounts_updated.csv')
  }

  async loginToMega(email: string, password: string): Promise<any> {
    const { print } = this.toolbox
    
    print.info(`Attempting to login with ${email}`)

    try {
      if (!this.page) throw new Error('Browser page not initialized')
      
      // Navigate to MEGA login page
      await this.page.goto('https://mega.nz/login', {
        waitUntil: 'networkidle',
        timeout: 30000,
      })

      // Wait for login form
      await this.page.waitForSelector('input[name="login-name2"]', {
        timeout: 10000,
      })

      // Fill login form
      await this.page.fill('input[name="login-name2"]', email)
      await this.page.fill('input[name="login-password2"]', password)

      // Click login button
      await this.page.click('.login-button')

      // Wait for response
      await this.page.waitForTimeout(3000)

      // Check for various scenarios
      const currentUrl = this.page.url()

      // Check if successfully logged in (redirected to fm)
      if (currentUrl.includes('/fm')) {
        print.success(`✅ Successfully logged in with ${email}`)
        return { success: true, needsReset: false }
      }

      // Check for password reset warning
      const resetWarningSelector =
        'div.mega-dialog.dialog-template-action.verify-email'
      const resetWarning = await this.page
        .locator(resetWarningSelector)
        .first()

      if ((await resetWarning.count()) > 0) {
        print.warning(`⚠️ Password reset warning detected for ${email}`)
        return await this.handlePasswordReset(email)
      }

      // Check for other error messages
      const errorSelector =
        '.warning-dialog-container, .login-warning, .error-message'
      const errorElement = await this.page.locator(errorSelector).first()

      if ((await errorElement.count()) > 0) {
        const errorText = await errorElement.textContent()
        print.error(`❌ Login error for ${email}: ${errorText}`)
        return { success: false, error: errorText }
      }

      print.error(`❌ Login failed for ${email} - unknown reason`)
      return { success: false, error: 'Unknown login failure' }
    } catch (error) {
      print.error(`❌ Error during login for ${email}:`, error.message)
      return { success: false, error: error.message }
    }
  }

  async handlePasswordReset(email: string): Promise<any> {
    const { print } = this.toolbox
    
    try {
      print.info(`Handling password reset for ${email}`)

      if (!this.page) throw new Error('Browser page not initialized')

      // Look for resend link button
      const resendSelectors = [
        'button:has-text("Resend email")',
        'a:has-text("Resend email")',
        'button:has-text("Send again")',
        'a:has-text("Send again")',
        'button.send-email',
        '.resend-link',
        '[data-i18n="7152"]',
        'button[class*="resend"]',
        'a[class*="resend"]',
      ]

      let resendButton = null
      for (const selector of resendSelectors) {
        try {
          resendButton = this.page.locator(selector).first()
          if ((await resendButton.count()) > 0) break
        } catch (e) {
          continue
        }
      }

      if (resendButton && (await resendButton.count()) > 0) {
        print.info(`Clicking resend link for ${email}`)
        await resendButton.click()
        await this.page.waitForTimeout(2000)
      }

      // Check if this is a guerrillamail account
      if (
        email.includes('guerrillamailblock.com') ||
        email.includes('sharklasers.com')
      ) {
        return await this.handleGuerrillaMailVerification(email)
      }

      print.warning(
        `⚠️ Password reset initiated for ${email}, but not a guerrillamail account`
      )
      return {
        success: false,
        needsReset: true,
        error: 'Manual verification needed',
      }
    } catch (error) {
      print.error(
        `❌ Error handling password reset for ${email}:`,
        error.message
      )
      return { success: false, error: error.message }
    }
  }

  async handleGuerrillaMailVerification(email: string): Promise<any> {
    const { print } = this.toolbox
    
    try {
      print.info(`Fetching emails for guerrillamail account: ${email}`)

      if (!this.browser) throw new Error('Browser not initialized')

      // Extract email prefix (part before @)
      const emailPrefix = email.split('@')[0]

      // Set guerrillamail session
      const setEmailUrl = `https://www.guerrillamail.com/ajax.php?f=set_email_user&email_user=${emailPrefix}&lang=en&sid_token=`

      // Create a new page for API calls
      const apiPage = await this.browser.newPage()

      // Set email
      await apiPage.goto(setEmailUrl)
      await apiPage.waitForTimeout(2000)

      // Get email list
      const getEmailsUrl =
        'https://www.guerrillamail.com/ajax.php?f=get_email_list&offset=0&seq=1&site=guerrillamail.com&lang=en'

      let verificationLink = null
      let attempts = 0
      const maxAttempts = 30 // Wait up to 5 minutes

      while (!verificationLink && attempts < maxAttempts) {
        print.info(
          `Checking for emails... attempt ${attempts + 1}/${maxAttempts}`
        )

        await apiPage.goto(getEmailsUrl)
        const response = await apiPage.evaluate(() => {
          return document.body.textContent
        })

        try {
          const emailData = JSON.parse(response)

          if (emailData.list && emailData.list.length > 0) {
            // Look for MEGA verification email
            const megaEmail = emailData.list.find(
              (email) =>
                (email.mail_from &&
                  (email.mail_from.includes('mega.nz') ||
                    email.mail_from.includes('mega.co.nz')) &&
                  (email.mail_subject.toLowerCase().includes('verify') ||
                    email.mail_subject.toLowerCase().includes('reset') ||
                    email.mail_subject.toLowerCase().includes('password'))) ||
                email.mail_subject.toLowerCase().includes('locked')
            )

            if (megaEmail) {
              print.info(`Found MEGA email: ${megaEmail.mail_subject}`)

              // Get email content
              const getEmailUrl = `https://www.guerrillamail.com/ajax.php?f=fetch_email&email_id=${megaEmail.mail_id}&site=guerrillamail.com&lang=en`
              await apiPage.goto(getEmailUrl)
              const emailContent = await apiPage.evaluate(() => {
                return document.body.textContent
              })

              const emailDetail = JSON.parse(emailContent)

              // Extract verification link
              const linkRegex = /https:\/\/mega\.nz\/emailverify[A-Za-z0-9]+/g
              const matches = emailDetail.mail_body.match(linkRegex)

              if (matches && matches.length > 0) {
                verificationLink = matches[0]
                print.info(`Found verification link: ${verificationLink}`)
                break
              }
            }
          }
        } catch (parseError) {
          print.warning('Error parsing email response:', parseError.message)
        }

        attempts++
        if (attempts < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 10000)) // Wait 10 seconds
        }
      }

      await apiPage.close()

      if (!verificationLink) {
        print.error(`❌ No verification link found for ${email}`)
        return { success: false, error: 'No verification email found' }
      }

      // Handle the verification link
      await this.loginBeforeReset(email, this.toolbox.config.PASSWORD || 'iamsal275', verificationLink)
      return await this.resetPassword(email)
    } catch (error) {
      print.error(
        `❌ Error handling guerrillamail verification for ${email}:`,
        error.message
      )
      return { success: false, error: error.message }
    }
  }

  async loginBeforeReset(email: string, currentPassword: string, verificationLink: string): Promise<any> {
    const { print } = this.toolbox
    
    try {
      print.info(`Processing verification link for ${email}`)

      if (!this.page) throw new Error('Browser page not initialized')

      // Navigate to verification link
      await this.page.goto(verificationLink, {
        waitUntil: 'networkidle',
        timeout: 30000,
      })

      // Wait for password reset form
      await this.page.waitForTimeout(3000)

      // Look for password input fields
      const passwordSelectors = [
        'input[type="password"]',
        'input[name="password"]',
        'input[name="newpassword"]',
        '.password-input',
      ]

      let passwordField = null

      for (const selector of passwordSelectors) {
        const fields = this.page.locator(selector)
        const count = await fields.count()
        if (count >= 2) {
          passwordField = fields.nth(0)
          break
        } else if (count === 1) {
          passwordField = fields.nth(0)
        }
      }

      if (!passwordField || (await passwordField.count()) === 0) {
        print.error(`❌ No password field found for ${email}`)
        return { success: false, error: 'Password reset form not found' }
      }

      // Fill password fields
      await passwordField.fill(currentPassword)

      const submitButton = this.page.locator('button.mega-button.positive.next').first()

      if (submitButton && (await submitButton.count()) > 0) {
        print.info('Will click submit')
        await submitButton.click()
        await this.page.waitForTimeout(3000)

        // Check if password was successfully reset
        const currentUrl = this.page.url()
        if (currentUrl.includes('success')) {
          print.success(`✅ Logged in successfully`)
        }
      }

      return {
        success: true,
        needsReset: true,
      }
    } catch (error) {
      print.error(
        `❌ Error processing verification link for ${email}:`,
        error.message
      )
      return { success: false, error: error.message }
    }
  }

  async resetPassword(email: string): Promise<any> {
    const { print } = this.toolbox
    
    try {
      print.info(`Resetting password for ${email}`)

      if (!this.page) throw new Error('Browser page not initialized')

      // Wait for the password reset dialog to be visible
      await this.page.waitForSelector('.mega-dialog.verify-email-set-new-pass', {
        timeout: 10000,
      })

      // Look for the specific password input fields based on the HTML structure
      const passwordField = this.page.locator('input[name="verify-email-set-new-pass1"]')
      const confirmPasswordField = this.page.locator('input[name="verify-email-set-new-pass2"]')

      // Check if password fields exist
      if ((await passwordField.count()) === 0) {
        print.error(`❌ No password field found for ${email}`)
        return { success: false, error: 'Password reset form not found' }
      }

      // Generate new password
      const newPassword = this.generateSecurePassword()
      print.info(`Generated new password for ${email}: ${newPassword}`)

      // Fill password fields
      await passwordField.fill(newPassword)
      await this.page.waitForTimeout(1000) // Wait for password strength validation

      if ((await confirmPasswordField.count()) > 0) {
        await confirmPasswordField.fill(newPassword)
        await this.page.waitForTimeout(1000) // Wait for confirmation validation
      }

      // Look for the Finish button
      const submitButton = this.page.locator('button.mega-button.positive.finish')

      if ((await submitButton.count()) > 0) {
        print.info(`Clicking Finish button for ${email}`)
        await submitButton.click()
        await this.page.waitForTimeout(3000)

        // Check if password was successfully reset
        const currentUrl = this.page.url()
        if (currentUrl.includes('/login') || currentUrl.includes('success')) {
          print.success(`✅ Password successfully reset for ${email}`)
          return {
            success: true,
            newPassword: newPassword,
            needsReset: false,
          }
        }

        // Check if we're still on the verification page but form disappeared
        const dialogExists = await this.page.locator('.mega-dialog.verify-email-set-new-pass').count()
        if (dialogExists === 0) {
          print.success(`✅ Password reset form completed for ${email}`)
          return {
            success: true,
            newPassword: newPassword,
            needsReset: false,
          }
        }
      } else {
        print.error(`❌ Finish button not found for ${email}`)
        return { success: false, error: 'Finish button not found' }
      }

      print.warning(
        `⚠️ Password reset form submitted for ${email}, verification needed`
      )
      return {
        success: true,
        newPassword: newPassword,
        needsReset: false,
      }
    } catch (error) {
      print.error(
        `❌ Error processing verification link for ${email}:`,
        error.message
      )
      return { success: false, error: error.message }
    }
  }

  generateSecurePassword(): string {
    const length = 12
    const charset =
      'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*'
    let password = ''

    // Ensure at least one of each type
    password += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(Math.random() * 26)] // uppercase
    password += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)] // lowercase
    password += '0123456789'[Math.floor(Math.random() * 10)] // number
    password += '!@#$%^&*'[Math.floor(Math.random() * 8)] // special

    // Fill the rest
    for (let i = 4; i < length; i++) {
      password += charset[Math.floor(Math.random() * charset.length)]
    }

    // Shuffle the password
    return password
      .split('')
      .sort(() => Math.random() - 0.5)
      .join('')
  }

  async processAccount(account: any): Promise<void> {
    const { print } = this.toolbox
    
    print.info(`\n📧 Processing account: ${account.email}`)

    try {
      const result = await this.loginToMega(account.email, account.password)

      if (result.success && !result.needsReset) {
        // Account is working fine
        this.updatedAccounts.push({
          ...account,
          status: 'active',
        })
        print.success(`✅ Account ${account.email} is active`)
      } else if (result.newPassword) {
        // Password was reset successfully
        this.updatedAccounts.push({
          ...account,
          password: result.newPassword,
          status: 'password_reset',
        })
        print.success(`✅ Account ${account.email} password reset successfully`)
      } else {
        // Account has issues
        this.updatedAccounts.push({
          ...account,
          status: `error: ${result.error || 'unknown'}`,
        })
        print.error(`❌ Account ${account.email} has issues: ${result.error}`)
      }
    } catch (error) {
      print.error(
        `❌ Unexpected error processing ${account.email}:`,
        error.message
      )
      this.updatedAccounts.push({
        ...account,
        status: `error: ${error.message}`,
      })
    }

    // Wait between accounts to avoid rate limiting
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }

  async run(): Promise<void> {
    const { print } = this.toolbox
    
    try {
      print.info('🚀 Starting MEGA login and password reset process...')

      await this.init()
      await this.loadAccounts()

      // Process only guerrillamail accounts or accounts that might need reset
      const accountsToProcess = this.accounts.filter(
        (account) =>
          account.email.includes('guerrillamailblock.com') ||
          account.email.includes('sharklasers.com') ||
          account.status === '-' ||
          account.status.includes('error')
      )

      print.info(`Found ${accountsToProcess.length} accounts to process`)

      for (const account of accountsToProcess) {
        await this.processAccount(account)
        // Reset browser state for next account
        await this.resetBrowserState()
      }

      // Add accounts that weren't processed to the updated list
      const processedEmails = new Set(this.updatedAccounts.map((a) => a.email))
      this.accounts.forEach((account) => {
        if (!processedEmails.has(account.email)) {
          this.updatedAccounts.push(account)
        }
      })

      await this.saveAccountsToCSV()
      print.success('✅ Process completed successfully!')
    } catch (error) {
      print.error('❌ Fatal error:', error.message)
    } finally {
      if (this.browser) {
        await this.browser.close()
      }
    }
  }
}

module.exports = command