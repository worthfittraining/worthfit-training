import { NextRequest, NextResponse } from 'next/server'
import { getClientByEmail, updateClient } from '@/lib/airtable'

type SavedRecipe = {
  name: string
  calories: number
  protein_g: number
  carbs_g: number
  fat_g: number
  fiber_g?: number
  servings: number
  saved_at: string
  // Compact ingredient list (only present for recipes saved after editing was added)
  ingredients?: unknown[]
}

export async function GET(req: NextRequest) {
  const email = req.nextUrl.searchParams.get('email')
  const query = req.nextUrl.searchParams.get('q') || ''
  if (!email) return NextResponse.json({ recipes: [] })

  try {
    const client = await getClientByEmail(email)
    if (!client?.fields?.Saved_Recipes) return NextResponse.json({ recipes: [] })

    const recipes: SavedRecipe[] = JSON.parse(String(client.fields.Saved_Recipes))
    const filtered = query
      ? recipes.filter(r => r.name.toLowerCase().includes(query.toLowerCase()))
      : recipes

    return NextResponse.json({ recipes: filtered })
  } catch {
    return NextResponse.json({ recipes: [] })
  }
}

export async function DELETE(req: NextRequest) {
  const body = await req.json()
  const { email, name } = body as { email: string; name: string }
  if (!email || !name) return NextResponse.json({ error: 'Missing fields' }, { status: 400 })

  try {
    const client = await getClientByEmail(email)
    if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 })

    let recipes: SavedRecipe[] = []
    if (client.fields?.Saved_Recipes) {
      try { recipes = JSON.parse(String(client.fields.Saved_Recipes)) } catch { recipes = [] }
    }

    const updated = recipes.filter(r => r.name.toLowerCase() !== name.toLowerCase())
    await updateClient(client.id, { Saved_Recipes: JSON.stringify(updated) })
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json()
  const { email, recipe, original_name } = body as { email: string; recipe: SavedRecipe; original_name?: string }
  if (!email || !recipe) return NextResponse.json({ error: 'Missing fields' }, { status: 400 })

  try {
    const client = await getClientByEmail(email)
    if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 })

    let recipes: SavedRecipe[] = []
    if (client.fields?.Saved_Recipes) {
      try { recipes = JSON.parse(String(client.fields.Saved_Recipes)) } catch { recipes = [] }
    }

    if (original_name) {
      // Editing an existing recipe (possibly renamed): replace it in place
      const origIdx = recipes.findIndex(r => r.name.toLowerCase() === original_name.toLowerCase())
      if (origIdx >= 0) recipes[origIdx] = recipe
      else recipes.unshift(recipe)
      // If renamed onto another existing recipe's name, drop the other one
      recipes = recipes.filter(r => r === recipe || r.name.toLowerCase() !== recipe.name.toLowerCase())
    } else {
      // Replace if same name exists, otherwise add
      const idx = recipes.findIndex(r => r.name.toLowerCase() === recipe.name.toLowerCase())
      if (idx >= 0) recipes[idx] = recipe
      else recipes.unshift(recipe)
    }

    const serialized = JSON.stringify(recipes)
    // Airtable long-text fields cap at 100,000 characters
    if (serialized.length > 95000) {
      return NextResponse.json({ error: 'Recipe storage is full — remove an old recipe first.' }, { status: 413 })
    }
    await updateClient(client.id, { Saved_Recipes: serialized })
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
