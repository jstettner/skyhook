import { Extension } from '@eld/sdk'
import * as Config from './Config.ts'
import * as Watch from './Watch.ts'

export default Extension.sensor({
  name: 'skyhook',
  config: Config.Config,
  run: (config, sensing) => Watch.run(config, sensing),
})
