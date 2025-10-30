import { GluegunCommand } from 'gluegun'
import * as path from 'path'
import { promises as rclone } from 'rclone.js'

const command: GluegunCommand = {
  name: 'update-rclone-config',
  description: 'Update rclone configuration with new account passwords',
  run: async (toolbox) => {
    const { print, filesystem } = toolbox

    // Check if accounts file exists
    const accountsFile = path.join(process.cwd(), 'generated', 'accounts.csv')
    if (!filesystem.exists(accountsFile)) {
      print.error('accounts.csv not found in generated directory')
      return
    }

    const updater = new RcloneConfigUpdater(toolbox)
    await updater.run()
  },
}

interface Account {
  email: string
  password: string
  remoteId: string
  status: string
}

interface RemoteConfig {
  [key: string]: string
}

interface RemoteConfigs {
  [remoteName: string]: RemoteConfig
}

class RcloneConfigUpdater {
  private toolbox: any
  private accounts: Account[] = []
  private currentRemotes: RemoteConfigs = {}

  constructor(toolbox: any) {
    this.toolbox = toolbox
  }

  async parseAccountsCSV(filePath: string): Promise<Account[]> {
    const { filesystem, print } = this.toolbox

    try {
      const csvContent = filesystem.read(filePath)
      const lines = csvContent.trim().split('\n')

      const accounts = lines
        .map((line) => {
          const [email, password, remoteId, status] = line.split(',')
          return {
            email: email?.trim(),
            password: password?.trim(),
            remoteId: remoteId?.trim(),
            status: status?.trim(),
          }
        })
        .filter(
          (account): account is Account =>
            !!account.email && !!account.password && !!account.remoteId
        )

      print.info(`📊 Parsed ${accounts.length} accounts from CSV`)
      return accounts
    } catch (error) {
      print.error('Error reading accounts.csv:', error.message)
      return []
    }
  }

  async getCurrentConfig(): Promise<RemoteConfigs> {
    const { print } = this.toolbox

    print.info('Fetching current rclone configuration...')

    try {
      const configDir = path.join(process.cwd(), 'generated')
      const configPath = path.join(configDir, 'rclone.conf')

      const result = await rclone.config('dump', {
        'max-depth': 1,
        env: {
          RCLONE_CONFIG: configPath,
        },
        shell: '/bin/sh',
      })

      const rcloneConfig = JSON.parse(result.toString('utf-8'))

      print.info('Current rclone config fetched successfully')
      print.info(`Found ${Object.keys(rcloneConfig).length} remotes`)

      return rcloneConfig
    } catch (error) {
      print.warning('Failed to fetch rclone configuration, using empty config')
      print.warning(error.message)
      return {}
    }
  }

  findMatchingRemote(account: Account, remotes: RemoteConfigs): string | null {
    const { email, remoteId } = account

    // Check for exact remote name matches
    const possibleRemoteNames = [`mega_${remoteId}`, `mega`, remoteId]

    for (const remoteName of possibleRemoteNames) {
      if (remotes[remoteName]) {
        // Verify the user email matches
        if (remotes[remoteName].user === email) {
          return remoteName
        }
      }
    }

    // Fallback: search all remotes for matching email
    for (const [remoteName, remoteConfig] of Object.entries(remotes)) {
      if (remoteConfig.user === email && remoteConfig.type === 'mega') {
        return remoteName
      }
    }

    return null
  }

  async updateRemotePassword(
    remoteName: string,
    newPassword: string
  ): Promise<boolean> {
    const { print } = this.toolbox

    print.info(`Updating password for remote: ${remoteName}`)

    try {
      const configDir = path.join(process.cwd(), 'generated')
      const configPath = path.join(configDir, 'rclone.conf')

      await rclone.config(
        ['password', remoteName, 'pass', newPassword],
        {
          env: {
            RCLONE_CONFIG: configPath,
          },
          shell: '/bin/sh',
        },
        { stdio: 'inherit' }
      )

      print.success(`✅ Successfully updated password for ${remoteName}`)
      return true
    } catch (error) {
      print.error(`❌ Failed to update password for ${remoteName}:`, error.message)
      return false
    }
  }

  async run(): Promise<void> {
    const { print } = this.toolbox

    try {
      print.info('🚀 Starting rclone config password update process...\n')

      // Get current configuration
      this.currentRemotes = await this.getCurrentConfig()

      // Read accounts from CSV
      const accountsFile = path.join(process.cwd(), 'generated', 'accounts.csv')
      print.info(`Reading accounts from: ${accountsFile}`)

      this.accounts = await this.parseAccountsCSV(accountsFile)

      if (this.accounts.length === 0) {
        print.error('❌ No valid accounts found in accounts.csv')
        return
      }

      print.info(`📊 Found ${this.accounts.length} accounts to process\n`)

      let updatedCount = 0
      let notFoundCount = 0

      // Process each account
      for (const account of this.accounts) {
        print.info(`Processing account: ${account.email}`)

        const matchingRemote = this.findMatchingRemote(
          account,
          this.currentRemotes
        )

        if (matchingRemote) {
          print.info(`📍 Found matching remote: ${matchingRemote}`)

          if (await this.updateRemotePassword(matchingRemote, account.password)) {
            updatedCount++
          }
        } else {
          print.warning(`⚠️  No matching remote found for: ${account.email}`)
          notFoundCount++
        }

        print.info('') // Empty line for readability
      }

      // Summary
      print.info('='.repeat(50))
      print.info('📈 SUMMARY:')
      print.success(`✅ Successfully updated: ${updatedCount} remotes`)
      print.warning(`⚠️  Not found: ${notFoundCount} accounts`)
      print.info(`📊 Total processed: ${this.accounts.length} accounts`)

      if (updatedCount > 0) {
        print.info('\n🔄 Updated configuration applied successfully!')
      }
    } catch (error) {
      print.error('❌ Fatal error:', error.message)
    }
  }
}

module.exports = command