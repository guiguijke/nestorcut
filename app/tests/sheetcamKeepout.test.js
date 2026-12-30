import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { jobKeepoutCorners, parseSheetCamJob, serializeSheetCamJob } from '../../shared/sheetcamJob'

const source = readFileSync(path.resolve(__dirname, 'fixtures/sheetcam/source.job'), 'latin1')

function corners(text) {
    const bytes = Buffer.from(text, 'latin1')
    const job = parseSheetCamJob(bytes)
    const result = jobKeepoutCorners(job)
    expect(Buffer.from(serializeSheetCamJob(job)).equals(bytes)).toBe(true)
    return result
}

describe('SheetCam · avertissement de zone d’exclusion au dépôt', () => {
    it('lit les deux coins et les deux axes, y compris les valeurs négatives', () => {
        const text = source.replace('Corner 1X=0', 'Corner 1X=12.5')
            .replace('Corner 1Y=0', 'Corner 1Y=-4')
            .replace('Corner 2X=0', 'Corner 2X=-0.25')
            .replace('Corner 2Y=0', 'Corner 2Y=8')
        expect(corners(text)).toEqual([
            { corner: '1', axis: 'X', value: 12.5 },
            { corner: '1', axis: 'Y', value: -4 },
            { corner: '2', axis: 'X', value: -0.25 },
            { corner: '2', axis: 'Y', value: 8 },
        ])
    })

    it('signale un seul axe non nul sans exiger un rectangle complet', () => {
        expect(corners(source.replace('Corner 2Y=0', 'Corner 2Y=-3.75'))).toEqual([
            { corner: '2', axis: 'Y', value: -3.75 },
        ])
    })

    it('ignore les zéros, même signés, et les autres champs de la section', () => {
        expect(corners(source)).toEqual([])
        expect(corners(source.replace('Corner 1X=0', 'Corner 1X=-0.0\r\nCorner 2Z=4\r\nCorner dX=5'))).toEqual([])
    })

    it('ne signale rien en l’absence de la section', () => {
        expect(corners(source.replace('[Work/keepout]', '[Work/other]').replace('Corner 1Y=0', 'Corner 1Y=5'))).toEqual([])
    })

    it('ignore les coordonnées hors section, avant et après', () => {
        const text = source.replace('[Work/keepout]', 'Corner 1X=5\r\n[Work/keepout]')
            .replace('[BinaryDataStart]', '[Other]\r\nCorner 2Y=-5\r\n[BinaryDataStart]')
        expect(corners(text)).toEqual([])
    })
})
